import { apiFetch } from '../api.js';
import { initAuth } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime } from '../dm.js';
import { sanitizeRichHtml, stripHtml } from '../sanitize.js';
import { showToast } from '../toast.js';

const urlParams = new URLSearchParams(window.location.search);
const editPostId = urlParams.get('edit');
const presetCommunityId = urlParams.get('community');

let quill = null;

async function loadCommunitiesDropdown(selectedId = null) {
    const select = document.getElementById('postCommunity');
    if (!select) return;
    try {
        const communities = await apiFetch('/communities?limit=50');
        select.innerHTML = `<option value="">Topluluk Seçilmedi (Genel Akış)</option>` +
            communities.map((c) => `<option value="${c.id}">n/${c.name} — ${c.display_name}</option>`).join('');
        if (selectedId) {
            select.value = String(selectedId);
        }
    } catch {
        // leave default option
    }
}

function renderFilePreview() {
    const input = document.getElementById('postMediaPage');
    const preview = document.getElementById('mediaPreviewList');
    if (!input || !preview) return;

    const files = Array.from(input.files || []);
    if (!files.length) {
        preview.innerHTML = '';
        return;
    }

    if (files.length > 10) {
        showToast('En fazla 10 dosya seçebilirsiniz.', 'warning');
        input.value = '';
        preview.innerHTML = '';
        return;
    }

    preview.innerHTML = files.map((f) => {
        const sizeMb = (f.size / (1024 * 1024)).toFixed(2);
        return `<span class="badge bg-soft text-body border rounded-pill px-3 py-2">${f.name} (${sizeMb} MB)</span>`;
    }).join('');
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

    if (editPostId) {
        document.getElementById('pageTitle').textContent = 'Gönderiyi Düzenle';
        submitBtn.textContent = 'Güncelle';
        document.getElementById('mediaUploadGroup')?.classList.add('d-none');
        document.getElementById('linkInputGroup')?.classList.add('d-none');
        document.getElementById('postCommunity').disabled = true;

        try {
            const post = await apiFetch(`/posts/${editPostId}`);
            if (post.user_id !== user.id) {
                showToast('Bu gönderiyi düzenleme yetkiniz yok.', 'danger');
                window.location.href = `post.html?id=${editPostId}`;
                return;
            }
            document.getElementById('postTitle').value = post.title || '';
            document.getElementById('postFlair').value = post.flair || '';
            await loadCommunitiesDropdown(post.community_id);
            quill.clipboard.dangerouslyPasteHTML(sanitizeRichHtml(post.content || ''));
        } catch (err) {
            showToast(err.message || 'Gönderi yüklenemedi.', 'danger');
        }
    } else {
        await loadCommunitiesDropdown(presetCommunityId);
    }

    document.getElementById('postMediaPage')?.addEventListener('change', renderFilePreview);

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const title = document.getElementById('postTitle').value.trim();
        const flair = document.getElementById('postFlair').value.trim();
        const communityId = document.getElementById('postCommunity').value;
        const linkUrl = document.getElementById('postLinkUrl')?.value.trim() || '';
        const rawHtml = quill.root.innerHTML;
        const hasText = stripHtml(rawHtml).length > 0;

        if (title.length < 3) {
            showToast('Başlık en az 3 karakter olmalıdır.', 'warning');
            return;
        }

        submitBtn.disabled = true;
        try {
            if (editPostId) {
                await apiFetch(`/posts/${editPostId}`, {
                    method: 'PUT',
                    body: {
                        title,
                        flair: flair || null,
                        content: hasText ? rawHtml : ''
                    }
                });
                window.location.href = `post.html?id=${editPostId}`;
                return;
            }

            const files = document.getElementById('postMediaPage').files;
            if (!hasText && files.length === 0 && !linkUrl) {
                showToast('İçerik, medya veya bağlantı eklemelisiniz.', 'warning');
                submitBtn.disabled = false;
                return;
            }

            const formData = new FormData();
            formData.append('title', title);
            if (communityId) formData.append('community_id', communityId);
            if (flair) formData.append('flair', flair);
            if (linkUrl) formData.append('link_url', linkUrl);
            formData.append('content', hasText ? rawHtml : '');

            for (let i = 0; i < files.length; i += 1) {
                formData.append('media', files[i]);
            }

            const created = await apiFetch('/posts', {
                method: 'POST',
                body: formData
            });
            window.location.href = `post.html?id=${created.id}`;
        } catch (err) {
            showToast(err.message || 'Gönderi kaydedilemedi.', 'danger');
            submitBtn.disabled = false;
        }
    });
})();
