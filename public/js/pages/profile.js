import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, refreshCurrentUser } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime, openDmModal } from '../dm.js';
import { renderPostCard, attachPostListHandlers } from '../postCard.js';
import { escapeHtml, safeUrl, formatRelativeTime } from '../sanitize.js';
import { showToast } from '../toast.js';

const urlParams = new URLSearchParams(window.location.search);
let profileUsername = urlParams.get('user');
let loadedUser = null;
let cropper = null;

function updateAvatarPreview() {
    const me = getCurrentUser();
    if (!me) return;
    const hair = document.getElementById('avatarHair').value;
    const mouth = document.getElementById('avatarMouth').value;
    const glasses = document.getElementById('avatarGlasses').value;
    const glassesParam = glasses === 'none' ? '' : `&glasses=${encodeURIComponent(glasses)}`;
    document.getElementById('previewAvatar').src =
        `https://api.dicebear.com/9.x/adventurer/svg?seed=${encodeURIComponent(me.username)}&hair=${encodeURIComponent(hair)}&mouth=${encodeURIComponent(mouth)}${glassesParam}`;
}

async function loadUserPosts() {
    const container = document.getElementById('userPostsContainer');
    try {
        const posts = await apiFetch(`/users/profile/${encodeURIComponent(profileUsername)}/posts`);
        container.innerHTML = posts.length
            ? posts.map(renderPostCard).join('')
            : '<div class="card border-0 shadow-sm rounded-4 p-4 text-center text-muted">Henüz gönderi yok.</div>';
    } catch {
        container.innerHTML = '<div class="alert alert-danger">Gönderiler yüklenemedi.</div>';
    }
}

async function loadUserComments() {
    const container = document.getElementById('userCommentsContainer');
    try {
        const comments = await apiFetch(`/users/profile/${encodeURIComponent(profileUsername)}/comments`);
        if (!comments.length) {
            container.innerHTML = '<div class="card border-0 shadow-sm rounded-4 p-4 text-center text-muted">Henüz yorum yok.</div>';
            return;
        }
        container.innerHTML = comments.map((c) => `
            <a href="post.html?id=${c.post_id}" class="card rounded-4 mb-2 text-decoration-none d-block" style="color: var(--text-main);">
                <div class="card-body p-3">
                    <div class="text-muted small mb-1">
                        <span class="fw-semibold">${escapeHtml(c.post_title || c.post_snippet || 'Gönderi')}</span>
                        &middot; ${formatRelativeTime(c.created_at)}
                    </div>
                    <div style="white-space: pre-wrap;">${escapeHtml(c.content)}</div>
                </div>
            </a>
        `).join('');
    } catch {
        container.innerHTML = '<div class="alert alert-danger">Yorumlar yüklenemedi.</div>';
    }
}

async function loadSavedPosts() {
    const container = document.getElementById('savedPostsContainer');
    if (!container) return;
    try {
        const data = await apiFetch('/users/me/saved');
        const posts = data.posts || [];
        container.innerHTML = posts.length
            ? posts.map(renderPostCard).join('')
            : '<div class="card border-0 shadow-sm rounded-4 p-4 text-center text-muted">Henüz kaydettiğiniz gönderi yok.</div>';
    } catch {
        container.innerHTML = '<div class="alert alert-danger">Kaydedilen gönderiler yüklenemedi.</div>';
    }
}

async function loadProfile() {
    const me = getCurrentUser();
    if (!profileUsername || profileUsername === 'me') {
        if (me) {
            profileUsername = me.username;
        } else {
            window.location.href = 'login.html';
            return;
        }
    }

    try {
        const user = await apiFetch(`/users/profile/${encodeURIComponent(profileUsername)}`);
        loadedUser = user;
        document.title = `Needit - u/${user.username}`;

        document.getElementById('profileUsername').textContent = `u/${user.username}`;
        document.getElementById('profileKarma').textContent = String(user.karma);
        document.getElementById('profileStats').textContent = `${user.post_count || 0} Gönderi · ${user.comment_count || 0} Yorum`;
        document.getElementById('profileJoined').textContent = new Date(user.created_at).toLocaleDateString('tr-TR');
        document.getElementById('profileBio').textContent = user.bio || '';

        const avatarImg = document.getElementById('profileAvatar');
        const avatarFallback = document.getElementById('profileAvatarFallback');
        const avatarUrl = safeUrl(user.avatar_url);

        if (avatarUrl) {
            avatarImg.src = avatarUrl;
            avatarImg.classList.remove('d-none');
            avatarFallback.classList.add('d-none');
        } else {
            avatarImg.classList.add('d-none');
            avatarFallback.classList.remove('d-none');
            avatarFallback.textContent = user.username.charAt(0).toUpperCase();
        }

        const awardsBox = document.getElementById('profileExclusiveAwards');
        if (awardsBox) {
            awardsBox.innerHTML = (user.exclusiveAwards || []).map((a) => `
                <span class="badge bg-primary-subtle text-primary-emphasis border rounded-pill px-3 py-1" title="${escapeHtml(a.description)}">
                    ${escapeHtml(a.icon)} ${escapeHtml(a.award_type)}
                </span>
            `).join('');
        }

        const isMe = me && me.username === user.username;
        const editBtn = document.getElementById('editProfileBtn');
        const dmUserBtn = document.getElementById('dmProfileUserBtn');
        const savedTabLi = document.getElementById('savedTabItem');

        if (isMe) {
            editBtn?.classList.remove('d-none');
            savedTabLi?.classList.remove('d-none');
            document.getElementById('bioInput').value = user.bio || '';

            if (user.avatar_config) {
                try {
                    const cfg = JSON.parse(user.avatar_config);
                    if (cfg.hair) document.getElementById('avatarHair').value = cfg.hair;
                    if (cfg.mouth) document.getElementById('avatarMouth').value = cfg.mouth;
                    if (cfg.glasses) document.getElementById('avatarGlasses').value = cfg.glasses;
                } catch {
                    // ignore non-builder config
                }
            }
            updateAvatarPreview();
            loadSavedPosts();
        } else if (me) {
            dmUserBtn?.classList.remove('d-none');
        }

        await Promise.all([loadUserPosts(), loadUserComments()]);
    } catch {
        document.getElementById('profileUsername').textContent = 'Kullanıcı Bulunamadı';
    }
}

function bindProfileHandlers() {
    attachPostListHandlers(document.getElementById('userPostsContainer'));
    attachPostListHandlers(document.getElementById('savedPostsContainer'));

    document.getElementById('dmProfileUserBtn')?.addEventListener('click', () => {
        if (loadedUser) openDmModal(loadedUser.id, loadedUser.username);
    });

    ['avatarHair', 'avatarMouth', 'avatarGlasses'].forEach((id) => {
        document.getElementById(id)?.addEventListener('change', updateAvatarPreview);
    });

    document.getElementById('saveBioForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const bio = document.getElementById('bioInput').value.trim();
        try {
            await apiFetch('/users/me/bio', { method: 'PUT', body: { bio } });
            document.getElementById('profileBio').textContent = bio;
            showToast('Biyografi güncellendi.', 'success');
        } catch (err) {
            showToast(err.message || 'Biyografi güncellenemedi.', 'danger');
        }
    });

    document.getElementById('changePasswordForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const currentPassword = document.getElementById('currentPasswordInput').value;
        const newPassword = document.getElementById('newPasswordInput').value;
        try {
            await apiFetch('/auth/password', {
                method: 'PUT',
                body: { currentPassword, newPassword }
            });
            e.target.reset();
            showToast('Şifreniz başarıyla güncellendi.', 'success');
        } catch (err) {
            showToast(err.message || 'Şifre güncellenemedi.', 'danger');
        }
    });

    document.getElementById('saveAvatarBuilderBtn')?.addEventListener('click', async () => {
        const me = getCurrentUser();
        if (!me) return;
        const hair = document.getElementById('avatarHair').value;
        const mouth = document.getElementById('avatarMouth').value;
        const glasses = document.getElementById('avatarGlasses').value;
        const glassesParam = glasses === 'none' ? '' : `&glasses=${encodeURIComponent(glasses)}`;
        const avatarUrl = `https://api.dicebear.com/9.x/adventurer/svg?seed=${encodeURIComponent(me.username)}&hair=${encodeURIComponent(hair)}&mouth=${encodeURIComponent(mouth)}${glassesParam}`;
        const config = JSON.stringify({ hair, mouth, glasses });

        try {
            await apiFetch('/auth/avatar', {
                method: 'POST',
                body: { avatarUrl, config }
            });
            await refreshCurrentUser();
            window.location.reload();
        } catch (err) {
            showToast(err.message || 'Avatar kaydedilemedi.', 'danger');
        }
    });

    document.getElementById('customAvatarFile')?.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (event) => {
            document.getElementById('cropperContainer').classList.remove('d-none');
            document.getElementById('uploadAvatarBtn').classList.remove('d-none');
            const image = document.getElementById('cropperImage');
            image.src = event.target.result;

            if (cropper) cropper.destroy();
            cropper = new window.Cropper(image, {
                aspectRatio: 1,
                viewMode: 1,
                dragMode: 'move',
                autoCropArea: 1,
                restore: false,
                guides: false,
                center: false,
                highlight: false,
                cropBoxMovable: false,
                cropBoxResizable: false,
                toggleDragModeOnDblclick: false
            });
        };
        reader.readAsDataURL(file);
    });

    document.getElementById('uploadAvatarBtn')?.addEventListener('click', () => {
        if (!cropper) return;
        cropper.getCroppedCanvas({ width: 300, height: 300 }).toBlob(async (blob) => {
            const formData = new FormData();
            formData.append('avatar', blob, 'avatar.jpg');
            try {
                await apiFetch('/auth/avatar', { method: 'POST', body: formData });
                await refreshCurrentUser();
                window.location.reload();
            } catch (err) {
                showToast(err.message || 'Avatar yüklenemedi.', 'danger');
            }
        }, 'image/jpeg', 0.9);
    });
}

(async () => {
    await initAuth();
    renderNavbar();
    initRealtime();
    bindProfileHandlers();
    await loadProfile();
})();
