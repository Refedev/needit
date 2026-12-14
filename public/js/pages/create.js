import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime } from '../dm.js';
import { sanitizeRichHtml, stripHtml, escapeHtml, safeUrl } from '../sanitize.js';
import { showToast } from '../toast.js';
import { postUrl } from '../routes.js';
import { renderLinkPreviewHtml } from '../postCard.js';

const DRAFT_KEY = 'needit_post_draft_v1';
const MAX_MEDIA_FILES = 10;
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

const urlParams = new URLSearchParams(window.location.search);
const editPostId = urlParams.get('edit');
const crosspostId = urlParams.get('crosspost');
const presetCommunityId = urlParams.get('community');

let quill = null;
let selectedFiles = [];
let previewUrls = [];
let isDirty = false;
let isSubmitting = false;
let linkPreviewSeq = 0;

let mediaOpen = false;
let linkOpen = false;
let pollOpen = false;
let lastQuillSelection = null;

function safeHexColor(val, fallback = 'var(--primary-color)') {
    return typeof val === 'string' && /^#[0-9a-f]{3,8}$/i.test(val.trim()) ? val.trim() : fallback;
}

function hydrateComposerAuthor(user) {
    const avatarImg = document.getElementById('composerUserAvatar');
    const avatarFb = document.getElementById('composerUserFallback');
    const nameEl = document.getElementById('composerUserName');
    const uname = user?.username || 'kullanici';
    const safeAvatar = user ? safeUrl(user.avatar_url) : '';

    if (nameEl) nameEl.textContent = `u/${uname}`;
    if (safeAvatar && avatarImg && avatarFb) {
        avatarImg.src = safeAvatar;
        avatarImg.classList.remove('d-none');
        avatarFb.classList.add('d-none');
    } else if (avatarFb) {
        avatarImg?.classList.add('d-none');
        avatarFb.classList.remove('d-none');
        avatarFb.textContent = uname.charAt(0).toUpperCase();
    }
}

function setEmbedState({ media, link, poll } = {}) {
    if (typeof media === 'boolean') mediaOpen = media;
    if (typeof link === 'boolean') linkOpen = link;
    if (typeof poll === 'boolean') pollOpen = poll;

    document.getElementById('mediaUploadGroup')?.classList.toggle('d-none', !mediaOpen);
    document.getElementById('linkInputGroup')?.classList.toggle('d-none', !linkOpen);
    document.getElementById('pollInputGroup')?.classList.toggle('d-none', !pollOpen);

    const mediaBtn = document.getElementById('toggleMediaEmbedBtn');
    const linkBtn = document.getElementById('toggleLinkEmbedBtn');
    const pollBtn = document.getElementById('togglePollEmbedBtn');

    mediaBtn?.classList.toggle('active', mediaOpen);
    mediaBtn?.setAttribute('aria-pressed', String(mediaOpen));
    linkBtn?.classList.toggle('active', linkOpen);
    linkBtn?.setAttribute('aria-pressed', String(linkOpen));
    pollBtn?.classList.toggle('active', pollOpen);
    pollBtn?.setAttribute('aria-pressed', String(pollOpen));
}

function resetCommunityContext() {
    const dot = document.getElementById('selectedCommDot');
    const rulesDisc = document.getElementById('createRulesDisclosure');
    const rulesList = document.getElementById('ctxCommRulesList');
    if (dot) dot.style.backgroundColor = 'var(--primary-color)';
    if (rulesDisc) {
        rulesDisc.open = false;
        rulesDisc.classList.add('d-none');
    }
    if (rulesList) rulesList.innerHTML = '';
}

async function loadSelectedCommunityDetails() {
    const select = document.getElementById('postCommunity');
    const host = document.getElementById('flairSuggestions');
    if (!select) return;
    const opt = select.options[select.selectedIndex];
    const slug = opt?.dataset?.slug;
    if (!slug) {
        if (host) {
            host.innerHTML = '';
            host.classList.add('d-none');
        }
        resetCommunityContext();
        return;
    }
    try {
        const comm = await apiFetch(`/communities/${encodeURIComponent(slug)}`, { auth: false });
        const postFlairs = (comm.flairs || []).filter((f) => f.kind === 'post');
        if (host) {
            if (postFlairs.length) {
                host.innerHTML = postFlairs.map((f) => `
                    <button type="button" class="badge rounded-pill border-0 py-1 px-2" data-pick-post-flair="${escapeHtml(f.label)}" style="background-color:${escapeHtml(f.bg_color)};color:${escapeHtml(f.text_color)};cursor:pointer;">
                        ${escapeHtml(f.label)}
                    </button>
                `).join('');
                host.classList.remove('d-none');
            } else {
                host.innerHTML = '';
                host.classList.add('d-none');
            }
        }

        const dot = document.getElementById('selectedCommDot');
        if (dot) dot.style.backgroundColor = safeHexColor(comm.banner_color);

        const rulesDisc = document.getElementById('createRulesDisclosure');
        const rulesLabel = document.getElementById('createRulesCountLabel');
        const rulesList = document.getElementById('ctxCommRulesList');
        const rules = Array.isArray(comm.rules) ? comm.rules.filter((r) => r && r.title) : [];

        if (rulesDisc && rulesList) {
            if (rules.length) {
                if (rulesLabel) rulesLabel.textContent = `Kurallar (${rules.length})`;
                rulesList.innerHTML = rules.map((r) => `
                    <li>
                        <div class="fw-semibold">${escapeHtml(r.title)}</div>
                        ${r.description ? `<div class="text-muted">${escapeHtml(r.description)}</div>` : ''}
                    </li>
                `).join('');
                rulesDisc.classList.remove('d-none');
            } else {
                rulesList.innerHTML = '';
                rulesDisc.open = false;
                rulesDisc.classList.add('d-none');
            }
        }
    } catch {
        if (host) {
            host.innerHTML = '';
            host.classList.add('d-none');
        }
    }
}

function renumberPollOptions() {
    const box = document.getElementById('pollOptionsContainer');
    if (!box) return;
    box.querySelectorAll('.poll-opt-row').forEach((row, idx) => {
        const badge = row.querySelector('.poll-opt-index');
        const input = row.querySelector('.poll-opt-input');
        if (badge) badge.textContent = String(idx + 1);
        if (input) input.placeholder = `Seçenek ${idx + 1}`;
    });
}

function addPollOptionRow(initialVal = '') {
    const box = document.getElementById('pollOptionsContainer');
    if (!box) return;
    const count = box.querySelectorAll('.poll-opt-input').length;
    if (count >= 6) {
        showToast('En fazla 6 seçenek ekleyebilirsiniz.', 'warning');
        return;
    }
    const row = document.createElement('div');
    row.className = 'input-group poll-opt-row';
    const indexSpan = document.createElement('span');
    indexSpan.className = 'input-group-text bg-soft poll-opt-index';
    indexSpan.textContent = String(count + 1);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-control bg-soft poll-opt-input';
    input.maxLength = 120;
    input.placeholder = `Seçenek ${count + 1}`;
    input.value = initialVal;
    const remBtn = document.createElement('button');
    remBtn.type = 'button';
    remBtn.className = 'btn btn-soft';
    remBtn.setAttribute('aria-label', 'Seçeneği kaldır');
    remBtn.innerHTML = '<i class="bi bi-x-lg" aria-hidden="true"></i>';
    remBtn.addEventListener('click', () => {
        if (box.querySelectorAll('.poll-opt-input').length > 2) {
            row.remove();
            renumberPollOptions();
        }
    });
    row.appendChild(indexSpan);
    row.appendChild(input);
    row.appendChild(remBtn);
    box.appendChild(row);
}

async function loadCommunitiesDropdown(selectedId = null) {
    const select = document.getElementById('postCommunity');
    if (!select) return;
    try {
        const communities = await apiFetch('/communities?limit=50');
        select.innerHTML = `<option value="">Genel Akış (n/all)</option>` +
            communities.map((c) => `<option value="${c.id}" data-slug="${escapeHtml(c.name)}">n/${escapeHtml(c.name)} — ${escapeHtml(c.display_name)}</option>`).join('');
        if (selectedId) {
            select.value = String(selectedId);
        }
        loadSelectedCommunityDetails();
    } catch {
        // leave default option
    }
}

function revokePreviewUrls() {
    previewUrls.forEach((u) => {
        try {
            URL.revokeObjectURL(u);
        } catch {
            // ignore
        }
    });
    previewUrls = [];
}

function renderFilePreview() {
    const preview = document.getElementById('mediaPreviewList');
    const countBadge = document.getElementById('mediaCountBadge');
    const dropzone = document.getElementById('mediaDropzone');
    if (countBadge) countBadge.textContent = `${selectedFiles.length} / ${MAX_MEDIA_FILES}`;
    dropzone?.classList.toggle('has-files', selectedFiles.length > 0);
    if (!preview) return;
    revokePreviewUrls();

    if (!selectedFiles.length) {
        preview.innerHTML = '';
        return;
    }

    preview.innerHTML = selectedFiles.map((f, idx) => {
        const objUrl = URL.createObjectURL(f);
        previewUrls.push(objUrl);
        const sizeMb = (f.size / (1024 * 1024)).toFixed(2);
        const isVideo = f.type.startsWith('video/');
        return `
        <div class="media-preview-tile">
            ${isVideo
                ? `<video src="${objUrl}" class="media-preview-thumb" muted playsinline></video><span class="media-video-pill">Video</span>`
                : `<img src="${objUrl}" class="media-preview-thumb" alt="${escapeHtml(f.name)}">`
            }
            <button type="button" class="media-preview-remove" data-remove-file-idx="${idx}" aria-label="Dosyayı kaldır">
                <i class="bi bi-x-lg" aria-hidden="true"></i>
            </button>
            <div class="p-1 px-2 text-truncate" style="font-size:0.74rem;" title="${escapeHtml(f.name)}">
                ${escapeHtml(f.name)} <span class="text-muted">(${sizeMb} MB)</span>
            </div>
        </div>`;
    }).join('');
}

function addMediaFiles(incomingList) {
    const incoming = Array.from(incomingList || []);
    if (!incoming.length) return;
    setEmbedState({ media: true });

    for (const file of incoming) {
        if (!file.type || (!file.type.startsWith('image/') && !file.type.startsWith('video/'))) {
            showToast(`${file.name}: Yalnızca görsel veya video dosyası ekleyebilirsiniz.`, 'warning');
            continue;
        }
        if (file.size > MAX_MEDIA_BYTES) {
            showToast(`${file.name}: Dosya boyutu 10MB sınırını aşıyor.`, 'warning');
            continue;
        }
        if (selectedFiles.length >= MAX_MEDIA_FILES) {
            showToast('En fazla 10 dosya ekleyebilirsiniz.', 'warning');
            break;
        }
        selectedFiles.push(file);
        isDirty = true;
    }
    renderFilePreview();
}

function updateTitleCounter() {
    const input = document.getElementById('postTitle');
    const counter = document.getElementById('titleCharCounter');
    if (!input || !counter) return;
    const len = input.value.length;
    counter.textContent = `${len} / 300`;
    counter.classList.toggle('is-warn', len >= 250 && len < 290);
    counter.classList.toggle('is-limit', len >= 290);
}

(async () => {
    renderNavbar();
    hydrateComposerAuthor(getCurrentUser());

    const user = await initAuth({ requireAuth: true });
    if (!user) return;
    renderNavbar();
    hydrateComposerAuthor(user);
    initRealtime();

    quill = new window.Quill('#editor-container', {
        theme: 'snow',
        placeholder: 'Gönderi içeriğini yaz veya alttan medya, bağlantı, anket ekle...',
        modules: {
            toolbar: {
                container: [
                    ['bold', 'italic', 'underline', 'strike'],
                    ['blockquote', 'code-block'],
                    [{ list: 'ordered' }, { list: 'bullet' }],
                    [{ header: [1, 2, 3, false] }],
                    ['link', 'clean']
                ],
                handlers: {
                    header(value) {
                        const q = this.quill;
                        const range = q.getSelection() || lastQuillSelection;
                        if (!range) return;

                        const headingVal = value ? Number(value) : false;
                        if (headingVal && range.length > 0) {
                            const text = q.getText();
                            let start = range.index;
                            let len = range.length;
                            if (len > 1 && text[start + len - 1] === '\n') {
                                len -= 1;
                            }
                            const end = start + len;
                            const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
                            const nextNl = text.indexOf('\n', end);
                            const lineEnd = nextNl === -1 ? Math.max(0, text.length - 1) : nextNl;

                            const hasLeading = text.slice(lineStart, start).trim().length > 0;
                            const hasTrailing = text.slice(end, lineEnd).trim().length > 0;

                            if (hasTrailing) {
                                q.insertText(end, '\n', 'user');
                                q.formatLine(end + 1, 1, 'header', false, 'user');
                            }
                            if (hasLeading) {
                                q.insertText(start, '\n', 'user');
                                q.formatLine(lineStart, 1, 'header', false, 'user');
                                start += 1;
                            }
                            q.formatLine(start, len, 'header', headingVal, 'user');
                            q.setSelection(start, len, 'silent');
                            lastQuillSelection = { index: start, length: len };
                            return;
                        }

                        q.setSelection(range.index, range.length, 'silent');
                        q.format('header', headingVal, 'user');
                        lastQuillSelection = range;
                    }
                }
            }
        }
    });

    quill.on('selection-change', (range) => {
        if (range) lastQuillSelection = range;
    });

    document.querySelector('.create-editor-shell .ql-toolbar')?.addEventListener('mousedown', (e) => {
        if (e.target.closest('.ql-picker-label, .ql-picker-item, button')) {
            e.preventDefault();
        }
    });

    const form = document.getElementById('createPostFormPage');
    const submitBtn = form.querySelector('button[type="submit"]');
    const submitBtnLabel = document.getElementById('submitBtnLabel') || submitBtn;

    document.getElementById('addPollOptionBtn')?.addEventListener('click', () => addPollOptionRow());

    document.getElementById('toggleMediaEmbedBtn')?.addEventListener('click', () => {
        setEmbedState({ media: !mediaOpen });
        if (mediaOpen && selectedFiles.length === 0) {
            document.getElementById('mediaDropzone')?.focus();
        }
    });

    document.getElementById('closeMediaEmbedBtn')?.addEventListener('click', () => {
        selectedFiles = [];
        renderFilePreview();
        setEmbedState({ media: false });
    });

    document.getElementById('toggleLinkEmbedBtn')?.addEventListener('click', () => {
        setEmbedState({ link: !linkOpen });
        if (linkOpen) document.getElementById('postLinkUrl')?.focus();
    });

    document.getElementById('removeLinkEmbedBtn')?.addEventListener('click', () => {
        const linkEl = document.getElementById('postLinkUrl');
        const box = document.getElementById('linkLivePreviewBox');
        if (linkEl) linkEl.value = '';
        if (box) {
            box.classList.add('d-none');
            box.innerHTML = '';
        }
        setEmbedState({ link: false });
    });

    document.getElementById('togglePollEmbedBtn')?.addEventListener('click', () => {
        setEmbedState({ poll: !pollOpen });
        if (pollOpen) document.querySelector('#pollOptionsContainer .poll-opt-input')?.focus();
    });

    document.getElementById('removePollEmbedBtn')?.addEventListener('click', () => {
        const container = document.getElementById('pollOptionsContainer');
        if (container) {
            const rows = container.querySelectorAll('.poll-opt-row');
            rows.forEach((r, idx) => {
                if (idx >= 2) r.remove();
                else {
                    const inp = r.querySelector('.poll-opt-input');
                    if (inp) inp.value = '';
                }
            });
            renumberPollOptions();
        }
        setEmbedState({ poll: false });
    });

    if (editPostId) {
        document.getElementById('pageTitle').textContent = 'Gönderiyi Düzenle';
        submitBtnLabel.textContent = 'Güncelle';
        document.getElementById('embedTogglesGroup')?.classList.add('d-none');
        document.getElementById('postCommunity').disabled = true;
        setEmbedState({ media: false, link: false, poll: false });

        try {
            const post = await apiFetch(`/posts/${editPostId}`);
            if (post.user_id !== user.id) {
                showToast('Bu gönderiyi düzenleme yetkiniz yok.', 'danger');
                window.location.href = postUrl(post);
                return;
            }
            document.getElementById('postTitle').value = post.title || '';
            updateTitleCounter();
            document.getElementById('postFlair').value = post.flair || '';
            document.getElementById('flagOc').checked = Boolean(post.is_oc);
            document.getElementById('flagSpoiler').checked = Boolean(post.is_spoiler);
            document.getElementById('flagNsfw').checked = Boolean(post.is_nsfw);
            await loadCommunitiesDropdown(post.community_id);
            quill.clipboard.dangerouslyPasteHTML(sanitizeRichHtml(post.content || ''));
        } catch (err) {
            showToast(err.message || 'Gönderi yüklenemedi.', 'danger');
        }
    } else {
        await loadCommunitiesDropdown(presetCommunityId);
        if (crosspostId) {
            try {
                const orig = await apiFetch(`/posts/${crosspostId}`);
                document.getElementById('crosspostPreviewBox')?.classList.remove('d-none');
                document.getElementById('crosspostPreviewTitle').textContent = `${orig.title} (u/${orig.username})`;
                document.getElementById('postTitle').value = orig.title || '';
                updateTitleCounter();
                document.getElementById('toggleMediaEmbedBtn')?.classList.add('d-none');
            } catch {
                showToast('Crosspost yapılacak gönderi yüklenemedi.', 'warning');
            }
        } else {
            // Restore saved draft for fresh posts
            try {
                const rawDraft = localStorage.getItem(DRAFT_KEY);
                if (rawDraft) {
                    const d = JSON.parse(rawDraft);
                    if (d && (d.title || stripHtml(d.contentHtml || '') || d.linkUrl || d.flair || d.pollOpen)) {
                        if (d.title) document.getElementById('postTitle').value = d.title;
                        if (d.flair) document.getElementById('postFlair').value = d.flair;
                        if (d.communityId && !presetCommunityId) {
                            document.getElementById('postCommunity').value = String(d.communityId);
                            loadSelectedCommunityDetails();
                        }
                        if (d.linkUrl) {
                            document.getElementById('postLinkUrl').value = d.linkUrl;
                            setEmbedState({ link: true });
                        }
                        if (d.pollOpen || (Array.isArray(d.pollOptions) && d.pollOptions.some(Boolean))) {
                            setEmbedState({ poll: true });
                            const opts = Array.isArray(d.pollOptions) ? d.pollOptions : [];
                            const inputs = document.querySelectorAll('#pollOptionsContainer .poll-opt-input');
                            opts.forEach((val, idx) => {
                                if (idx < inputs.length) inputs[idx].value = val;
                                else if (idx < 6) addPollOptionRow(val);
                            });
                        }
                        document.getElementById('flagOc').checked = Boolean(d.isOc);
                        document.getElementById('flagSpoiler').checked = Boolean(d.isSpoiler);
                        document.getElementById('flagNsfw').checked = Boolean(d.isNsfw);
                        if (d.contentHtml) {
                            quill.clipboard.dangerouslyPasteHTML(sanitizeRichHtml(d.contentHtml));
                        }
                        updateTitleCounter();
                        document.getElementById('draftControls')?.classList.remove('d-none');
                    }
                }
            } catch {
                // ignore malformed draft
            }
        }
    }

    const titleEl = document.getElementById('postTitle');
    titleEl?.addEventListener('input', updateTitleCounter);

    const handleQuickSubmitKey = (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !isSubmitting) {
            e.preventDefault();
            form.requestSubmit();
        }
    };
    titleEl?.addEventListener('keydown', handleQuickSubmitKey);
    quill.root.addEventListener('keydown', handleQuickSubmitKey);

    document.getElementById('postCommunity')?.addEventListener('change', loadSelectedCommunityDetails);
    document.getElementById('flairSuggestions')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-pick-post-flair]');
        if (!btn) return;
        const flairInput = document.getElementById('postFlair');
        if (flairInput) {
            flairInput.value = btn.dataset.pickPostFlair;
            flairInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });

    // Drag & drop + click dropzone + whole-card drop
    const fileInput = document.getElementById('postMediaPage');
    const dropzone = document.getElementById('mediaDropzone');
    const liveCard = document.getElementById('createLiveCard');
    const previewList = document.getElementById('mediaPreviewList');

    fileInput?.addEventListener('change', (e) => {
        addMediaFiles(e.target.files);
        e.target.value = '';
    });

    dropzone?.addEventListener('click', () => fileInput?.click());
    dropzone?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInput?.click();
        }
    });

    liveCard?.addEventListener('dragenter', (e) => {
        if (!editPostId && e.dataTransfer?.types?.includes('Files')) {
            setEmbedState({ media: true });
        }
    });

    ['dragenter', 'dragover'].forEach((evt) => {
        dropzone?.addEventListener(evt, (e) => {
            e.preventDefault();
            dropzone.classList.add('is-dragover');
        });
    });
    ['dragleave', 'drop'].forEach((evt) => {
        dropzone?.addEventListener(evt, (e) => {
            e.preventDefault();
            dropzone.classList.remove('is-dragover');
        });
    });
    dropzone?.addEventListener('drop', (e) => {
        if (e.dataTransfer?.files?.length) {
            addMediaFiles(e.dataTransfer.files);
        }
    });
    previewList?.addEventListener('click', (e) => {
        const remBtn = e.target.closest('[data-remove-file-idx]');
        if (!remBtn) return;
        const idx = Number(remBtn.dataset.removeFileIdx);
        if (Number.isInteger(idx) && idx >= 0 && idx < selectedFiles.length) {
            selectedFiles.splice(idx, 1);
            renderFilePreview();
        }
    });

    // Live link preview
    const linkInput = document.getElementById('postLinkUrl');
    const linkPreviewBox = document.getElementById('linkLivePreviewBox');
    let linkPreviewTimer = null;
    const refreshLinkPreview = () => {
        if (!linkPreviewBox || !linkInput) return;
        const val = linkInput.value.trim();
        clearTimeout(linkPreviewTimer);
        if (!/^https?:\/\/\S+/i.test(val)) {
            linkPreviewBox.classList.add('d-none');
            linkPreviewBox.innerHTML = '';
            return;
        }
        linkPreviewTimer = setTimeout(async () => {
            const seq = ++linkPreviewSeq;
            linkPreviewBox.classList.remove('d-none');
            linkPreviewBox.innerHTML = '<div class="small text-muted p-2"><span class="spinner-border spinner-border-sm me-2"></span>Bağlantı önizlemesi alınıyor...</div>';
            try {
                const res = await apiFetch('/posts/link-preview', { method: 'POST', body: { url: val } });
                if (seq !== linkPreviewSeq) return;
                if (res.preview) {
                    linkPreviewBox.innerHTML = renderLinkPreviewHtml(res.preview, val);
                } else {
                    linkPreviewBox.innerHTML = '<div class="small text-muted px-2">Bu bağlantı için meta önizleme bulunamadı.</div>';
                }
            } catch {
                if (seq === linkPreviewSeq) {
                    linkPreviewBox.classList.add('d-none');
                }
            }
        }, 500);
    };
    linkInput?.addEventListener('input', refreshLinkPreview);
    if (linkInput?.value) refreshLinkPreview();

    // Draft autosave + dirty tracking
    let draftTimer = null;
    const saveDraftDebounced = () => {
        isDirty = true;
        if (editPostId || crosspostId) return;
        clearTimeout(draftTimer);
        draftTimer = setTimeout(() => {
            try {
                const pollOptions = pollOpen
                    ? Array.from(document.querySelectorAll('#pollOptionsContainer .poll-opt-input')).map((el) => el.value.trim())
                    : [];
                const payload = {
                    title: document.getElementById('postTitle')?.value || '',
                    flair: document.getElementById('postFlair')?.value || '',
                    communityId: document.getElementById('postCommunity')?.value || '',
                    linkUrl: linkOpen ? (document.getElementById('postLinkUrl')?.value || '') : '',
                    pollOpen,
                    pollOptions,
                    isOc: Boolean(document.getElementById('flagOc')?.checked),
                    isSpoiler: Boolean(document.getElementById('flagSpoiler')?.checked),
                    isNsfw: Boolean(document.getElementById('flagNsfw')?.checked),
                    contentHtml: stripHtml(quill.root.innerHTML).length ? quill.root.innerHTML : ''
                };
                const hasContent = payload.title || payload.contentHtml || payload.linkUrl || payload.flair || payload.pollOpen;
                if (hasContent) {
                    localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
                    document.getElementById('draftControls')?.classList.remove('d-none');
                }
            } catch {
                // ignore storage failure
            }
        }, 500);
    };

    form.addEventListener('input', saveDraftDebounced);
    form.addEventListener('change', saveDraftDebounced);
    quill.on('text-change', (_delta, _old, source) => {
        if (source === 'user') saveDraftDebounced();
    });

    document.getElementById('clearDraftBtn')?.addEventListener('click', () => {
        try {
            localStorage.removeItem(DRAFT_KEY);
        } catch {
            // ignore
        }
        form.reset();
        quill.setText('');
        selectedFiles = [];
        renderFilePreview();
        updateTitleCounter();
        setEmbedState({ media: false, link: false, poll: false });
        linkPreviewBox?.classList.add('d-none');
        document.getElementById('draftControls')?.classList.add('d-none');
        loadSelectedCommunityDetails();
        isDirty = false;
        showToast('Taslak temizlendi.', 'info');
    });

    window.addEventListener('beforeunload', (e) => {
        if (isDirty && !isSubmitting) {
            e.preventDefault();
            e.returnValue = '';
        }
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const title = document.getElementById('postTitle').value.trim();
        const flair = document.getElementById('postFlair').value.trim();
        const communityId = document.getElementById('postCommunity').value;
        const linkUrl = linkOpen ? (document.getElementById('postLinkUrl')?.value.trim() || '') : '';
        const isOc = document.getElementById('flagOc').checked;
        const isSpoiler = document.getElementById('flagSpoiler').checked;
        const isNsfw = document.getElementById('flagNsfw').checked;
        const rawHtml = quill.root.innerHTML;
        const hasText = stripHtml(rawHtml).length > 0;

        if (title.length < 3) {
            showToast('Başlık en az 3 karakter olmalıdır.', 'warning');
            return;
        }

        submitBtn.disabled = true;
        isSubmitting = true;
        submitBtnLabel.textContent = editPostId ? 'Güncelleniyor...' : 'Paylaşılıyor...';
        const resetSubmitState = () => {
            submitBtn.disabled = false;
            isSubmitting = false;
            submitBtnLabel.textContent = editPostId ? 'Güncelle' : 'Paylaş';
        };
        try {
            if (editPostId) {
                await apiFetch(`/posts/${editPostId}`, {
                    method: 'PUT',
                    body: {
                        title,
                        flair: flair || null,
                        content: hasText ? rawHtml : '',
                        is_oc: isOc,
                        is_spoiler: isSpoiler,
                        is_nsfw: isNsfw
                    }
                });
                isDirty = false;
                const updatedPost = await apiFetch(`/posts/${editPostId}`);
                window.location.href = postUrl(updatedPost);
                return;
            }

            const files = selectedFiles;
            const pollOpts = pollOpen
                ? Array.from(document.querySelectorAll('#pollOptionsContainer .poll-opt-input')).map((el) => el.value.trim()).filter(Boolean)
                : [];

            if (pollOpen && pollOpts.length < 2) {
                showToast('Anket için en az 2 seçenek girmelisiniz.', 'warning');
                resetSubmitState();
                return;
            }
            if (linkOpen && !linkUrl) {
                showToast('Bağlantı ekini açık bıraktınız; bir URL girin veya eki kaldırın.', 'warning');
                resetSubmitState();
                return;
            }
            if (!hasText && files.length === 0 && !linkUrl && pollOpts.length < 2 && !crosspostId) {
                showToast('İçerik, medya, bağlantı veya anket eklemelisiniz.', 'warning');
                resetSubmitState();
                return;
            }

            const formData = new FormData();
            formData.append('title', title);
            if (communityId) formData.append('community_id', communityId);
            if (flair) formData.append('flair', flair);
            if (linkUrl) formData.append('link_url', linkUrl);
            if (pollOpts.length >= 2) {
                formData.append('poll_options', JSON.stringify(pollOpts));
                formData.append('poll_duration_days', document.getElementById('pollDurationSelect').value);
            }
            if (crosspostId) formData.append('crosspost_of', crosspostId);
            formData.append('is_oc', String(isOc));
            formData.append('is_spoiler', String(isSpoiler));
            formData.append('is_nsfw', String(isNsfw));
            formData.append('content', hasText ? rawHtml : '');

            for (let i = 0; i < files.length; i += 1) {
                formData.append('media', files[i]);
            }

            const created = await apiFetch('/posts', {
                method: 'POST',
                body: formData
            });
            try {
                localStorage.removeItem(DRAFT_KEY);
            } catch {
                // ignore
            }
            isDirty = false;
            const detail = await apiFetch(`/posts/${created.id}`);
            window.location.href = postUrl(detail);
        } catch (err) {
            showToast(err.message || 'Gönderi kaydedilemedi.', 'danger');
            resetSubmitState();
        }
    });
})();
