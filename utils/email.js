const { NODE_ENV, RESEND_API_KEY, EMAIL_FROM } = require('../config/env');
const { logger } = require('./logger');

const testOutbox = [];

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isEmailConfigured() {
    return Boolean(RESEND_API_KEY);
}

function getTestOutbox() {
    return testOutbox;
}

function clearTestOutbox() {
    testOutbox.length = 0;
}

async function sendEmail({ to, subject, html, text }) {
    if (NODE_ENV === 'test') {
        testOutbox.push({
            to,
            subject,
            html,
            text,
            createdAt: new Date().toISOString()
        });
        return { delivered: true, mode: 'test' };
    }

    if (!RESEND_API_KEY) {
        logger.info('email_dev_fallback', { to, subject, text });
        return { delivered: false, mode: 'console' };
    }

    const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${RESEND_API_KEY}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            from: EMAIL_FROM,
            to: [to],
            subject,
            html,
            text
        }),
        signal: AbortSignal.timeout(8000)
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
        logger.error('resend_send_failed', {
            status: res.status,
            message: data?.message || 'Unknown error'
        });
        throw new Error(data?.message || 'E-posta gönderilemedi.');
    }

    return { delivered: true, mode: 'resend', id: data?.id || null };
}

function buildEmailLayout({ title, greeting, bodyParagraph, ctaLabel, ctaUrl, expiryNote, footerNote }) {
    const safeTitle = escapeHtml(title);
    const safeGreeting = escapeHtml(greeting);
    const safeBody = escapeHtml(bodyParagraph);
    const safeCta = escapeHtml(ctaLabel);
    const safeUrl = escapeHtml(ctaUrl);
    const safeExpiry = escapeHtml(expiryNote);
    const safeFooter = escapeHtml(footerNote);

    return `<!DOCTYPE html>
<html lang="tr">
<head><meta charset="UTF-8"><title>${safeTitle}</title></head>
<body style="margin:0;padding:24px;background-color:#f1f4f9;font-family:Arial,Helvetica,sans-serif;color:#0b1220;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;margin:0 auto;background-color:#ffffff;border-radius:16px;border:1px solid #e2e8f0;overflow:hidden;">
    <tr>
      <td style="padding:24px 28px;background:linear-gradient(135deg,#3b76f6,#2563eb);color:#ffffff;">
        <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;">Needit.</div>
        <div style="font-size:14px;opacity:0.92;margin-top:4px;">${safeTitle}</div>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;">
        <p style="margin:0 0 12px;font-size:15px;font-weight:700;">${safeGreeting}</p>
        <p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#475569;">${safeBody}</p>
        <div style="text-align:center;margin:24px 0;">
          <a href="${safeUrl}" style="display:inline-block;padding:12px 26px;background-color:#3b76f6;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;border-radius:999px;">${safeCta}</a>
        </div>
        <p style="margin:0 0 12px;font-size:12px;color:#64748b;">${safeExpiry}</p>
        <p style="margin:0;font-size:12px;color:#64748b;word-break:break-all;">Buton çalışmazsa bağlantıyı tarayıcınıza kopyalayın:<br><a href="${safeUrl}" style="color:#3b76f6;">${safeUrl}</a></p>
      </td>
    </tr>
    <tr>
      <td style="padding:16px 28px;background-color:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
        ${safeFooter}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function sendVerificationEmail({ to, username, verifyUrl }) {
    const subject = 'Needit - E-posta Adresinizi Doğrulayın';
    const text = `Merhaba u/${username},\n\nNeedit hesabınızın e-posta adresini doğrulamak için aşağıdaki bağlantıya tıklayın (24 saat geçerlidir):\n${verifyUrl}\n\nBu isteği siz yapmadıysanız bu e-postayı görmezden gelebilirsiniz.`;
    const html = buildEmailLayout({
        title: 'E-posta Doğrulama',
        greeting: `Merhaba u/${username},`,
        bodyParagraph: 'Needit hesabınızdaki e-posta adresini doğrulamak için aşağıdaki butona tıklayın.',
        ctaLabel: 'E-postamı Doğrula',
        ctaUrl: verifyUrl,
        expiryNote: 'Bu doğrulama bağlantısı 24 saat boyunca geçerlidir.',
        footerNote: 'Bu işlemi siz başlatmadıysanız bu e-postayı güvenle silebilirsiniz.'
    });

    return sendEmail({ to, subject, html, text });
}

async function sendPasswordResetEmail({ to, username, resetUrl }) {
    const subject = 'Needit - Şifre Sıfırlama Talebi';
    const text = `Merhaba u/${username},\n\nŞifrenizi sıfırlamak için aşağıdaki bağlantıya tıklayın (1 saat geçerlidir):\n${resetUrl}\n\nŞifre sıfırlama talebinde bulunmadıysanız bu e-postayı görmezden gelebilirsiniz.`;
    const html = buildEmailLayout({
        title: 'Şifre Sıfırlama',
        greeting: `Merhaba u/${username},`,
        bodyParagraph: 'Hesabınız için şifre sıfırlama talebi aldık. Yeni şifre belirlemek için aşağıdaki butona tıklayın.',
        ctaLabel: 'Şifremi Sıfırla',
        ctaUrl: resetUrl,
        expiryNote: 'Bu sıfırlama bağlantısı güvenlik amacıyla 1 saat boyunca geçerlidir.',
        footerNote: 'Bu talebi siz oluşturmadıysanız şifreniz değiştirilmeyecektir.'
    });

    return sendEmail({ to, subject, html, text });
}

module.exports = {
    isEmailConfigured,
    getTestOutbox,
    clearTestOutbox,
    sendEmail,
    sendVerificationEmail,
    sendPasswordResetEmail
};
