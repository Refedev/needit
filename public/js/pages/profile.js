import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, refreshCurrentUser, requireAuthOrRedirect, logout } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime, openDmModal } from '../dm.js';
import { renderPostCard, attachPostListHandlers } from '../postCard.js';
import { escapeHtml, safeUrl, formatRelativeTime, renderIcon } from '../sanitize.js';
import { showToast } from '../toast.js';
import { parseUsernameFromLocation, postUrl } from '../routes.js';
import { renderCommentMarkdown } from '../markdown.js';
import { confirmDialog } from '../confirm.js';

let profileUsername = parseUsernameFromLocation();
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

function renderCommentCard(c) {
    const link = postUrl({ id: c.post_id, title: c.post_title, community_name: c.community_name });
    return `
        <a href="${link}" class="card rounded-4 mb-2 text-decoration-none d-block" style="color: var(--text-main);">
            <div class="card-body p-3">
                <div class="text-muted small mb-1">
                    <span class="fw-semibold">${escapeHtml(c.post_title || c.post_snippet || 'Gönderi')}</span>
                    &middot; ${formatRelativeTime(c.created_at)} &middot; ${c.score ?? 0} puan
                </div>
                <div class="small">${renderCommentMarkdown(c.content)}</div>
            </div>
        </a>
    `;
}

async function loadOverview() {
    const container = document.getElementById('userOverviewContainer');
    try {
        const items = await apiFetch(`/users/profile/${encodeURIComponent(profileUsername)}/overview`);
        if (!items.length) {
            container.innerHTML = '<div class="card rounded-4 p-4 text-center text-muted">Henüz etkinlik yok.</div>';
            return;
        }
        container.innerHTML = items.map((it) => (
            it.item_type === 'post' ? renderPostCard(it.post) : renderCommentCard(it.comment)
        )).join('');
    } catch {
        container.innerHTML = '<div class="alert alert-danger">Genel bakış yüklenemedi.</div>';
    }
}

async function loadUserPosts() {
    const container = document.getElementById('userPostsContainer');
    try {
        const posts = await apiFetch(`/users/profile/${encodeURIComponent(profileUsername)}/posts`);
        container.innerHTML = posts.length
            ? posts.map((p) => renderPostCard(p)).join('')
            : '<div class="card rounded-4 p-4 text-center text-muted">Henüz gönderi yok.</div>';
    } catch {
        container.innerHTML = '<div class="alert alert-danger">Gönderiler yüklenemedi.</div>';
    }
}

async function loadUserComments() {
    const container = document.getElementById('userCommentsContainer');
    try {
        const comments = await apiFetch(`/users/profile/${encodeURIComponent(profileUsername)}/comments`);
        container.innerHTML = comments.length
            ? comments.map(renderCommentCard).join('')
            : '<div class="card rounded-4 p-4 text-center text-muted">Henüz yorum yok.</div>';
    } catch {
        container.innerHTML = '<div class="alert alert-danger">Yorumlar yüklenemedi.</div>';
    }
}

async function loadOwnerCollection(endpoint, containerId, emptyText) {
    const container = document.getElementById(containerId);
    if (!container) return;
    try {
        const data = await apiFetch(endpoint);
        const posts = data.posts || [];
        container.innerHTML = posts.length
            ? posts.map((p) => renderPostCard(p)).join('')
            : `<div class="card rounded-4 p-4 text-center text-muted">${emptyText}</div>`;
    } catch {
        container.innerHTML = '<div class="alert alert-danger">İçerikler yüklenemedi.</div>';
    }
}

function syncAccountSecurityUi(me) {
    const googleBadge = document.getElementById('profileGoogleBadge');
    const currentWrap = document.getElementById('currentPasswordWrap');
    const currentInput = document.getElementById('currentPasswordInput');
    const noPassHint = document.getElementById('googleNoPasswordHint');
    const titleEl = document.getElementById('changePasswordTitle');
    const submitBtn = document.getElementById('changePasswordSubmitBtn');

    if (googleBadge) {
        googleBadge.classList.toggle('d-none', !me?.google_linked);
    }

    const noPassword = me?.has_password === false;
    currentWrap?.classList.toggle('d-none', noPassword);
    noPassHint?.classList.toggle('d-none', !noPassword);
    if (currentInput) {
        currentInput.required = !noPassword;
        if (noPassword) currentInput.value = '';
    }
    if (titleEl) titleEl.textContent = noPassword ? 'Şifre Oluştur' : 'Şifre Değiştir';
    if (submitBtn) submitBtn.textContent = noPassword ? 'Şifre Oluştur' : 'Şifreyi Güncelle';
}

async function loadProfile() {
    const me = getCurrentUser();
    if (!profileUsername || profileUsername === 'me') {
        if (me) {
            profileUsername = me.username;
        } else {
            window.location.href = '/login';
            return;
        }
    }

    try {
        const user = await apiFetch(`/users/profile/${encodeURIComponent(profileUsername)}`);
        loadedUser = user;
        document.title = `u/${user.username} — Needit`;

        document.getElementById('profileUsername').textContent = `u/${user.username}`;
        document.getElementById('profileKarma').textContent = String(user.karma);
        document.getElementById('profilePostKarma').textContent = String(user.post_karma ?? 0);
        document.getElementById('profileCommentKarma').textContent = String(user.comment_karma ?? 0);
        const statPosts = document.getElementById('profileStatPosts');
        const statComments = document.getElementById('profileStatComments');
        if (statPosts) statPosts.textContent = String(user.post_count || 0);
        if (statComments) statComments.textContent = String(user.comment_count || 0);
        document.getElementById('profileFollowers').textContent = String(user.follower_count || 0);
        document.getElementById('profileJoined').textContent = new Date(user.created_at).toLocaleDateString('tr-TR');
        document.getElementById('profileBio').textContent = user.bio || '';
        document.getElementById('profileCakeBadge')?.classList.toggle('d-none', !user.is_cake_day);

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
            awardsBox.innerHTML = (user.exclusiveAwards || []).map((a) => {
                const tierCls = a.tier ? ` trophy-pill--${escapeHtml(a.tier)}` : '';
                return `
                <span class="trophy-pill${tierCls}" title="${escapeHtml(a.description)}">
                    ${renderIcon(a.icon || 'bi-patch-check-fill')} <span>${escapeHtml(a.award_type)}</span>
                </span>`;
            }).join('');
        }

        const isMe = me && me.username === user.username;
        const streakBadge = document.getElementById('profileStreakBadge');
        if (streakBadge) {
            const sCur = Math.max(0, Number(user.streak?.current ?? user.streak_current ?? 0));
            const sLongest = Math.max(0, Number(user.streak?.longest ?? user.streak_longest ?? 0));
            const sActive = Boolean(user.streak?.active_today ?? user.streak_active_today ?? false);
            const showStreak = sCur > 0 || sLongest > 0 || isMe;
            streakBadge.classList.toggle('d-none', !showStreak);
            streakBadge.classList.toggle('is-active-today', sActive);
            const daysEl = document.getElementById('profileStreakDays');
            const bestWrap = document.getElementById('profileStreakBest');
            const longestEl = document.getElementById('profileStreakLongest');
            if (daysEl) daysEl.textContent = String(sCur);
            if (longestEl) longestEl.textContent = String(sLongest);
            if (bestWrap) bestWrap.classList.toggle('d-none', !(sLongest > sCur));
        }
        const milestonesCard = document.getElementById('profileMilestonesCard');
        const milestonesGrid = document.getElementById('profileMilestonesGrid');
        const milestonesSummary = document.getElementById('profileMilestonesSummary');
        if (milestonesCard && milestonesGrid) {
            const list = Array.isArray(user.milestones) ? user.milestones : [];
            if (isMe && list.length) {
                const doneCount = list.filter((m) => m.unlocked).length;
                if (milestonesSummary) milestonesSummary.textContent = `${doneCount} / ${list.length}`;
                milestonesGrid.innerHTML = list.map((m) => `
                    <div class="milestone-card ${m.unlocked ? 'is-unlocked' : ''}">
                        <div class="d-flex align-items-center justify-content-between gap-2 mb-2">
                            <span class="d-inline-flex align-items-center gap-2 fw-bold small min-w-0">
                                <span class="milestone-icon"><i class="bi ${escapeHtml(m.icon || 'bi-award-fill')}" aria-hidden="true"></i></span>
                                <span class="text-truncate">${escapeHtml(m.title)}</span>
                            </span>
                            <span class="badge rounded-pill ${m.unlocked ? 'badge-pinned' : 'bg-soft text-muted border'}" style="font-size:0.75rem;">
                                ${m.unlocked ? 'Açıldı' : escapeHtml(m.reward || '')}
                            </span>
                        </div>
                        <div class="milestone-progress mb-1">
                            <div class="milestone-fill" style="width: ${Math.min(100, Math.max(0, Number(m.pct || 0)))}%;"></div>
                        </div>
                        <div class="d-flex justify-content-between align-items-center small text-muted" style="font-variant-numeric: tabular-nums;">
                            <span>${escapeHtml(m.hint || '')}</span>
                            <span class="fw-semibold">${Number(m.current || 0)} / ${Number(m.target || 0)}</span>
                        </div>
                    </div>
                `).join('');
                milestonesCard.classList.remove('d-none');
            } else {
                milestonesCard.classList.add('d-none');
                milestonesGrid.innerHTML = '';
            }
        }
        const editBtn = document.getElementById('editProfileBtn');
        const settingsLink = document.getElementById('profileSettingsLink');
        const dmUserBtn = document.getElementById('dmProfileUserBtn');
        const followBtn = document.getElementById('followUserBtn');
        const blockBtn = document.getElementById('blockUserBtn');

        if (isMe) {
            editBtn?.classList.remove('d-none');
            settingsLink?.classList.remove('d-none');
            document.querySelectorAll('.owner-only-tab').forEach((el) => el.classList.remove('d-none'));
            const coinBadge = document.getElementById('profileCoinBadge');
            if (coinBadge) {
                coinBadge.classList.remove('d-none');
                document.getElementById('profileCoins').textContent = String(user.coins ?? 0);
            }
            document.getElementById('bioInput').value = user.bio || '';

            const emailInput = document.getElementById('emailInput');
            const emailStatusBadge = document.getElementById('profileEmailStatusBadge');
            const emailResendBtn = document.getElementById('profileResendVerifyBtn');
            if (emailInput) emailInput.value = me.email || '';
            if (emailStatusBadge) {
                if (!me.email) {
                    emailStatusBadge.textContent = 'Eklenmedi';
                    emailStatusBadge.className = 'badge rounded-pill bg-soft text-muted border';
                    emailResendBtn?.classList.add('d-none');
                } else if (me.email_verified) {
                    emailStatusBadge.textContent = 'Doğrulandı';
                    emailStatusBadge.className = 'badge rounded-pill badge-pinned';
                    emailResendBtn?.classList.add('d-none');
                } else {
                    emailStatusBadge.textContent = 'Doğrulanmadı';
                    emailStatusBadge.className = 'badge rounded-pill badge-locked';
                    emailResendBtn?.classList.remove('d-none');
                }
            }
            syncAccountSecurityUi(me);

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

            loadOwnerCollection('/users/me/saved', 'savedPostsContainer', 'Henüz kaydettiğiniz gönderi yok.');
            loadOwnerCollection('/users/me/upvoted', 'upvotedPostsContainer', 'Henüz yukarı oy verdiğiniz gönderi yok.');
            loadOwnerCollection('/users/me/downvoted', 'downvotedPostsContainer', 'Henüz aşağı oy verdiğiniz gönderi yok.');
            loadOwnerCollection('/users/me/hidden', 'hiddenPostsContainer', 'Gizlediğiniz gönderi yok.');
        } else if (me) {
            dmUserBtn?.classList.remove('d-none');
            followBtn?.classList.remove('d-none');
            blockBtn?.classList.remove('d-none');
            if (followBtn) {
                followBtn.textContent = user.is_following ? 'Takip Ediliyor' : 'Takip Et';
                followBtn.className = `btn rounded-pill px-4 fw-semibold ${user.is_following ? 'btn-soft' : 'btn-primary'}`;
            }
            if (blockBtn) {
                blockBtn.textContent = user.is_blocked ? 'Engeli Kaldır' : 'Engelle';
            }
        }

        await Promise.all([loadOverview(), loadUserPosts(), loadUserComments()]);
    } catch {
        document.getElementById('profileUsername').textContent = 'Kullanıcı Bulunamadı';
    }
}

function bindProfileHandlers() {
    [
        'userOverviewContainer',
        'userPostsContainer',
        'savedPostsContainer',
        'upvotedPostsContainer',
        'downvotedPostsContainer',
        'hiddenPostsContainer'
    ].forEach((id) => {
        attachPostListHandlers(document.getElementById(id), {
            onChanged: () => loadOwnerCollection('/users/me/hidden', 'hiddenPostsContainer', 'Gizlediğiniz gönderi yok.')
        });
    });

    document.getElementById('dmProfileUserBtn')?.addEventListener('click', () => {
        if (loadedUser) openDmModal(loadedUser.id, loadedUser.username);
    });

    document.getElementById('followUserBtn')?.addEventListener('click', async (e) => {
        if (!requireAuthOrRedirect() || !loadedUser) return;
        const btn = e.currentTarget;
        if (btn.dataset.busy === '1') return;
        const followersEl = document.getElementById('profileFollowers');
        const wasFollowing = btn.classList.contains('btn-soft');
        const prevFollowers = Number(followersEl?.textContent || 0);
        const optimisticFollowing = !wasFollowing;

        btn.dataset.busy = '1';
        btn.textContent = optimisticFollowing ? 'Takip Ediliyor' : 'Takip Et';
        btn.className = `btn rounded-pill px-4 fw-semibold ${optimisticFollowing ? 'btn-soft' : 'btn-primary'}`;
        if (followersEl) followersEl.textContent = String(Math.max(0, prevFollowers + (optimisticFollowing ? 1 : -1)));

        try {
            const res = await apiFetch(`/users/profile/${encodeURIComponent(loadedUser.username)}/follow`, { method: 'POST' });
            btn.textContent = res.following ? 'Takip Ediliyor' : 'Takip Et';
            btn.className = `btn rounded-pill px-4 fw-semibold ${res.following ? 'btn-soft' : 'btn-primary'}`;
            if (followersEl) followersEl.textContent = String(res.follower_count);
            showToast(res.following ? 'Kullanıcı takip edildi.' : 'Takipten çıkıldı.', 'success');
        } catch (err) {
            btn.textContent = wasFollowing ? 'Takip Ediliyor' : 'Takip Et';
            btn.className = `btn rounded-pill px-4 fw-semibold ${wasFollowing ? 'btn-soft' : 'btn-primary'}`;
            if (followersEl) followersEl.textContent = String(prevFollowers);
            showToast(err.message || 'İşlem başarısız.', 'danger');
        } finally {
            delete btn.dataset.busy;
        }
    });

    document.getElementById('blockUserBtn')?.addEventListener('click', async (e) => {
        if (!requireAuthOrRedirect() || !loadedUser) return;
        const btn = e.currentTarget;
        try {
            const res = await apiFetch(`/users/profile/${encodeURIComponent(loadedUser.username)}/block`, { method: 'POST' });
            btn.textContent = res.blocked ? 'Engeli Kaldır' : 'Engelle';
            showToast(res.blocked ? 'Kullanıcı engellendi.' : 'Kullanıcı engeli kaldırıldı.', 'success');
            if (res.blocked) {
                const fBtn = document.getElementById('followUserBtn');
                if (fBtn) {
                    fBtn.textContent = 'Takip Et';
                    fBtn.className = 'btn btn-primary rounded-pill px-4 fw-semibold';
                }
            }
        } catch (err) {
            showToast(err.message || 'İşlem başarısız.', 'danger');
        }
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

    document.getElementById('changeEmailForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('emailInput').value.trim();
        const password = document.getElementById('emailCurrentPassword').value;
        try {
            const res = await apiFetch('/auth/me/email', {
                method: 'PUT',
                body: { email, password }
            });
            document.getElementById('emailCurrentPassword').value = '';
            sessionStorage.removeItem('needit_verify_banner_dismissed');
            await refreshCurrentUser();
            renderNavbar();
            const badge = document.getElementById('profileEmailStatusBadge');
            const resendBtn = document.getElementById('profileResendVerifyBtn');
            if (badge) {
                badge.textContent = 'Doğrulanmadı';
                badge.className = 'badge rounded-pill badge-locked';
            }
            resendBtn?.classList.remove('d-none');
            showToast(res.message || 'E-posta güncellendi.', 'success');
        } catch (err) {
            showToast(err.message || 'E-posta güncellenemedi.', 'danger');
        }
    });

    document.getElementById('profileResendVerifyBtn')?.addEventListener('click', async () => {
        const btn = document.getElementById('profileResendVerifyBtn');
        if (btn) btn.disabled = true;
        try {
            const res = await apiFetch('/auth/resend-verification', { method: 'POST' });
            showToast(res.message || 'Doğrulama bağlantısı gönderildi.', 'success');
        } catch (err) {
            showToast(err.message || 'Gönderilemedi.', 'danger');
        } finally {
            setTimeout(() => {
                if (btn) btn.disabled = false;
            }, 4000);
        }
    });

    document.getElementById('changePasswordForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const currentPassword = document.getElementById('currentPasswordInput').value;
        const newPassword = document.getElementById('newPasswordInput').value;
        const body = currentPassword ? { currentPassword, newPassword } : { newPassword };
        try {
            const res = await apiFetch('/auth/password', {
                method: 'PUT',
                body
            });
            e.target.reset();
            await refreshCurrentUser();
            syncAccountSecurityUi(getCurrentUser());
            showToast(res.message || 'Şifreniz başarıyla güncellendi.', 'success');
        } catch (err) {
            showToast(err.message || 'Şifre güncellenemedi.', 'danger');
        }
    });

    document.getElementById('openAccountPrefsTabBtn')?.addEventListener('click', async () => {
        try {
            const prefs = await apiFetch('/auth/me/notif-prefs');
            document.querySelectorAll('[data-notif-pref]').forEach((cb) => {
                const key = cb.dataset.notifPref;
                cb.checked = prefs[key] !== false;
            });
        } catch {
            // keep default checked state
        }
    });

    document.getElementById('notifPrefsForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {};
        document.querySelectorAll('[data-notif-pref]').forEach((cb) => {
            body[cb.dataset.notifPref] = Boolean(cb.checked);
        });
        try {
            await apiFetch('/auth/me/notif-prefs', { method: 'PUT', body });
            showToast('Bildirim tercihleri kaydedildi.', 'success');
        } catch (err) {
            showToast(err.message || 'Tercihler kaydedilemedi.', 'danger');
        }
    });

    document.getElementById('exportDataBtn')?.addEventListener('click', async () => {
        try {
            const data = await apiFetch('/users/me/export');
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `needit-export-${data.profile?.username || 'user'}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            showToast('Verileriniz indirildi.', 'success');
        } catch (err) {
            showToast(err.message || 'Dışa aktarma başarısız.', 'danger');
        }
    });

    document.getElementById('deleteAccountForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const password = document.getElementById('deleteAccountPassword').value;
        const confirmed = await confirmDialog({
            title: 'Hesabı Kalıcı Sil',
            message: 'Hesabınız, gönderileriniz ve yorumlarınız kalıcı olarak silinecek. Devam etmek istiyor musunuz?',
            confirmLabel: 'Evet, Hesabı Sil',
            variant: 'danger'
        });
        if (!confirmed) return;
        try {
            await apiFetch('/auth/me', { method: 'DELETE', body: { password } });
            await logout();
        } catch (err) {
            showToast(err.message || 'Hesap silinemedi.', 'danger');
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
    renderNavbar();
    await initAuth();
    renderNavbar();
    initRealtime();
    bindProfileHandlers();
    await loadProfile();
})();
