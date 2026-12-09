import { apiFetch } from '../api.js';
import { initAuth } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime } from '../dm.js';
import { sanitizeRichHtml, stripHtml, escapeHtml } from '../sanitize.js';
import { showToast } from '../toast.js';
import { postUrl } from '../routes.js';
import { renderLinkPreviewHtml } from '../postCard.js';
import { openCreateCommunityModal } from '../createCommunityModal.js';

const DRAFT_KEY = 'needit_post_draft_v1';
const MAX_MEDIA_FILES = 10;
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

const urlParams = new URLSearchParams(window.location.search);
const editPostId = urlParams.get('edit');
const crosspostId = urlParams.get('crosspost');
const presetCommunityId = urlParams.get('community');

let quill = null;
let createMode = 'text'; // 'text' | 'link' | 'poll'
let selectedFiles = [];
let previewUrls = [];
let isDirty = false;
let isSubmitting = false;
let linkPreviewSeq = 0;

async function loadCommunityFlairSuggestions() {
    const select = document.getElementById('postCommunity');
    const host = document.getElementById('flairSuggestions');
    if (!select || !host) return;
    const opt = select.options[select.selectedIndex];
    const slug = opt?.dataset?.slug;
    if (!slug) {
        host.innerHTML = '';
        return;
    }
    try {
        const res = await apiFetch(`/communities/${encodeURIComponent(slug)}/flairs`, { auth: false });
        const postFlairs = (res.flairs || []).filter((f) => f.kind === 'post');
        host.innerHTML = postFlairs.map((f) => `
            <button type="button" class="badge rounded-pill border-0 py-1 px-2" data-pick-post-flair="${escapeHtml(f.label)}" style="background-color:${escapeHtml(f.bg_color)};color:${escapeHtml(f.text_color)};cursor:pointer;">
                ${escapeHtml(f.label)}
            </button>
        `).join('');
    } catch {
        host.innerHTML = '';
    }
}

async function loadCommunitiesDropdown(selectedId = null) {
    const select = document.getElementById('postCommunity');
    if (!select) return;
    try {
        const communities = await apiFetch('/communities?limit=50');
        select.innerHTML = `<option value="">Topluluk Seçilmedi (Genel Akış)</option>` +
            communities.map((c) => `<option value="${c.id}" data-slug="${escapeHtml(c.name)}">n/${escapeHtml(c.name)} — ${escapeHtml(c.display_name)}</option>`).join('');
        if (selectedId) {
            select.value = String(selectedId);
        }
        loadCommunityFlairSuggestions();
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
                ? `<video src="${objUrl}" class="media-preview-thumb" muted playsinline></video>`
                : `<img src="${objUrl}" class="media-preview-thumb" alt="${escapeHtml(f.name)}">`
            }
            <button type="button" class="media-preview-remove" data-remove-file-idx="${idx}" aria-label="Dosyayı kaldır">
                <i class="bi bi-x-lg" aria-hidden="true"></i>
            </button>
            <div class="p-1 px-2 text-truncate" style="font-size:0.7rem;" title="${escapeHtml(f.name)}">
                ${escapeHtml(f.name)} <span class="text-muted">(${sizeMb} MB)</span>
            </div>
        </div>`;
    }).join('');
}

function addMediaFiles(incomingList) {
    const incoming = Array.from(incomingList || []);
    if (!incoming.length) return;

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
    counter.classList.toggle('text-warning', len >= 270);
}

function switchCreateMode(mode) {
    createMode = mode;
    document.querySelectorAll('[data-create-mode]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.createMode === mode);
    });
    document.getElementById('linkInputGroup')?.classList.toggle('d-none', mode !== 'link');
    document.getElementById('pollInputGroup')?.classList.toggle('d-none', mode !== 'poll');
    document.getElementById('mediaUploadGroup')?.classList.toggle('d-none', mode !== 'text');
}

(async () => {
    const user = await initAuth({ requireAuth: true });
    if (!user) return;
    renderNavbar();
    initRealtime();

    quill = new window.Quill('#editor-container', {
        theme: 'snow',
        placeholder: 'Düşüncelerini yaz...',
        modules: {
            toolbar: [
                ['bold', 'italic', 'underline', 'strike'],
                ['blockquote', 'code-block'],
                [{ list: 'ordered' }, { list: 'bullet' }],
                [{ header: [1, 2, 3, false] }],
                ['link', 'clean']
            ]
        }
    });

    const form = document.getElementById('createPostFormPage');
    const submitBtn = form.querySelector('button[type="submit"]');

    document.getElementById('createTypeTabs')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-create-mode]');
        if (!btn) return;
        switchCreateMode(btn.dataset.createMode);
    });

    document.getElementById('addPollOptionBtn')?.addEventListener('click', () => {
        const box = document.getElementById('pollOptionsContainer');
        const count = box.querySelectorAll('.poll-opt-input').length;
        if (count >= 6) {
            showToast('En fazla 6 seçenek ekleyebilirsiniz.', 'warning');
            return;
        }
        const row = document.createElement('div');
        row.className = 'input-group poll-opt-row';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'form-control bg-soft poll-opt-input';
        input.maxLength = 120;
        input.placeholder = `Seçenek ${count + 1}`;
        const remBtn = document.createElement('button');
        remBtn.type = 'button';
        remBtn.className = 'btn btn-soft';
        remBtn.setAttribute('aria-label', 'Seçeneği kaldır');
        remBtn.innerHTML = '<i class="bi bi-x-lg" aria-hidden="true"></i>';
        remBtn.addEventListener('click', () => {
            if (box.querySelectorAll('.poll-opt-input').length > 2) {
                row.remove();
            }
        });
        row.appendChild(input);
        row.appendChild(remBtn);
        box.appendChild(row);
    });

    if (editPostId) {
        document.getElementById('pageTitle').textContent = 'Gönderiyi Düzenle';
        submitBtn.textContent = 'Güncelle';
        document.getElementById('createTypeTabs')?.classList.add('d-none');
        document.getElementById('mediaUploadGroup')?.classList.add('d-none');
        document.getElementById('linkInputGroup')?.classList.add('d-none');
        document.getElementById('pollInputGroup')?.classList.add('d-none');
        document.getElementById('postCommunity').disabled = true;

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
                document.getElementById('createTypeTabs')?.classList.add('d-none');
                document.getElementById('mediaUploadGroup')?.classList.add('d-none');
            } catch {
                showToast('Crosspost yapılacak gönderi yüklenemedi.', 'warning');
            }
        } else {
            // Restore saved draft for fresh posts
            try {
                const rawDraft = localStorage.getItem(DRAFT_KEY);
                if (rawDraft) {
                    const d = JSON.parse(rawDraft);
                    if (d && (d.title || stripHtml(d.contentHtml || '') || d.linkUrl || d.flair)) {
                        if (d.title) document.getElementById('postTitle').value = d.title;
                        if (d.flair) document.getElementById('postFlair').value = d.flair;
                        if (d.communityId && !presetCommunityId) {
                            document.getElementById('postCommunity').value = String(d.communityId);
                        }
                        if (d.linkUrl) document.getElementById('postLinkUrl').value = d.linkUrl;
                        if (d.createMode && ['text', 'link', 'poll'].includes(d.createMode)) {
                            switchCreateMode(d.createMode);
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

    document.getElementById('postCommunity')?.addEventListener('change', loadCommunityFlairSuggestions);
    document.getElementById('createCommunityInlineBtn')?.addEventListener('click', () => {
        openCreateCommunityModal({
            onCreated: async (created) => {
                await loadCommunitiesDropdown(created.id);
            }
        });
    });
    document.getElementById('flairSuggestions')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-pick-post-flair]');
        if (!btn) return;
        const flairInput = document.getElementById('postFlair');
        if (flairInput) {
            flairInput.value = btn.dataset.pickPostFlair;
            flairInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });

    // Drag & drop + click dropzone
    const fileInput = document.getElementById('postMediaPage');
    const dropzone = document.getElementById('mediaDropzone');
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
                const payload = {
                    title: document.getElementById('postTitle')?.value || '',
                    flair: document.getElementById('postFlair')?.value || '',
                    communityId: document.getElementById('postCommunity')?.value || '',
                    createMode,
                    linkUrl: document.getElementById('postLinkUrl')?.value || '',
                    isOc: Boolean(document.getElementById('flagOc')?.checked),
                    isSpoiler: Boolean(document.getElementById('flagSpoiler')?.checked),
                    isNsfw: Boolean(document.getElementById('flagNsfw')?.checked),
                    contentHtml: stripHtml(quill.root.innerHTML).length ? quill.root.innerHTML : ''
                };
                const hasContent = payload.title || payload.contentHtml || payload.linkUrl || payload.flair;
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
        switchCreateMode('text');
        linkPreviewBox?.classList.add('d-none');
        document.getElementById('draftControls')?.classList.add('d-none');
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
        const linkUrl = document.getElementById('postLinkUrl')?.value.trim() || '';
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
            const pollOpts = createMode === 'poll'
                ? Array.from(document.querySelectorAll('.poll-opt-input')).map((el) => el.value.trim()).filter(Boolean)
                : [];

            if (createMode === 'poll' && pollOpts.length < 2) {
                showToast('Anket için en az 2 seçenek girmelisiniz.', 'warning');
                submitBtn.disabled = false;
                isSubmitting = false;
                return;
            }
            if (createMode === 'link' && !linkUrl) {
                showToast('Bağlantı URL’si girmelisiniz.', 'warning');
                submitBtn.disabled = false;
                isSubmitting = false;
                return;
            }
            if (!hasText && files.length === 0 && !linkUrl && pollOpts.length < 2 && !crosspostId) {
                showToast('İçerik, medya, bağlantı veya anket eklemelisiniz.', 'warning');
                submitBtn.disabled = false;
                isSubmitting = false;
                return;
            }

            const formData = new FormData();
            formData.append('title', title);
            if (communityId) formData.append('community_id', communityId);
            if (flair) formData.append('flair', flair);
            if (createMode === 'link' && linkUrl) formData.append('link_url', linkUrl);
            if (createMode === 'poll' && pollOpts.length >= 2) {
                formData.append('poll_options', JSON.stringify(pollOpts));
                formData.append('poll_duration_days', document.getElementById('pollDurationSelect').value);
            }
            if (crosspostId) formData.append('crosspost_of', crosspostId);
            formData.append('is_oc', String(isOc));
            formData.append('is_spoiler', String(isSpoiler));
            formData.append('is_nsfw', String(isNsfw));
            formData.append('content', hasText ? rawHtml : '');

            if (createMode === 'text') {
                for (let i = 0; i < files.length; i += 1) {
                    formData.append('media', files[i]);
                }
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
            submitBtn.disabled = false;
            isSubmitting = false;
        }
    });
})();
