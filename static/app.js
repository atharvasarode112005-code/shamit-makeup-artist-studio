/* Small compatibility helpers for older mobile browsers. */
(function () {
  if (!Object.fromEntries) {
    Object.fromEntries = function (entries) {
      var result = {};
      for (var pair of entries) result[pair[0]] = pair[1];
      return result;
    };
  }
  if (!window.CSS) window.CSS = {};
  if (!window.CSS.escape) {
    window.CSS.escape = function (value) {
      return String(value).replace(/[^a-zA-Z0-9_-]/g, function (character) {
        return '\\' + character;
      });
    };
  }
}());
/* Shamit Makeup Artist — Python + SQLite persistence, authenticated admin and original local media. */
(() => {
  'use strict';

  const PAGE_SIZE = 8;
  // Private browsing and restrictive mobile browsers can block localStorage.
  // Never let a storage exception prevent the studio from starting.
  const safeStorageGet = (key, fallback = null) => { try { return (window.localStorage.getItem(key) != null ? window.localStorage.getItem(key) : fallback); } catch (_) { return fallback; } };
  const safeStorageSet = (key, value) => { try { window.localStorage.setItem(key, value); } catch (_) { /* Storage is optional. */ } };
  const state = { db: null, authenticated: false, route: '/', theme: safeStorageGet('mas_theme', 'light') || 'light', mobileNav: false, adminSidebar: false, workFilter: 'all', reviewRating: 5, pagination: {}, lightboxItems: [], lightboxIndex: 0, blobUrls: new Map(), pendingUploads: [] };
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const uid = () => (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const nowISO = () => new Date().toISOString();
  const esc = (v = '') => String(v != null ? v : '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const has = v => v !== null && v !== undefined && String(v).trim() !== '';
  const num = n => String(n).padStart(2, '0');
  const niceDate = v => { if (!v) return ''; const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
  const cleanPhone = v => String(v || '').replace(/[\s()+.-]/g, '');
  const internationalPhone = v => { const digits = cleanPhone(v); if (digits.length === 10) return `91${digits}`; if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`; return digits; };
  const settings = () => state.db.business_settings[0];
  const serviceRows = () => [...state.db.services].sort((a,b) => a.display_order - b.display_order || a.name.localeCompare(b.name));
  const categoryRows = () => [...state.db.gallery_categories].sort((a,b) => a.display_order - b.display_order || a.name.localeCompare(b.name));
  const galleryRows = () => [...state.db.gallery].sort((a,b) => a.display_order - b.display_order || a.created_at.localeCompare(b.created_at));
  const reviewRows = () => [...state.db.reviews].sort((a,b) => new Date(b.review_date) - new Date(a.review_date));
  const categoryName = id => (state.db.gallery_categories.find(c => c.id === id) || {}).name || 'Uncategorised';
  const instagramHandle = value => { try { const path = new URL(value).pathname.replace(/\/$/, ''); return path ? `@${path.split('/').filter(Boolean).pop()}` : 'Instagram profile'; } catch (_) { return value || 'Instagram profile'; } };

  const defaultState = () => {
    const serviceSeeds = [
      ['Engagement Look', 'A thoughtfully refined makeup look for your engagement celebration, designed to complement your personal style and occasion.'],
      ['Bridal Look', 'A bespoke bridal makeup look created to enhance your features and bring a polished, camera-ready finish to your wedding day.'],
      ['Party Look', 'A beautifully balanced makeup look for parties and special celebrations, tailored to the mood and styling of your event.'],
      ['Baby Shower Look', 'A soft, occasion-ready makeup look for a baby shower, finished to feel graceful, fresh and comfortable.'],
      ['Pre-Wedding Look', 'A refined makeup look for pre-wedding celebrations and photography, planned to complement your outfit and setting.'],
      ['Groom Makeup Look', 'A natural, well-groomed finish designed to look polished in person and in photographs while retaining a fresh appearance.'],
      ['Sider Makeup', 'A coordinated makeup look for family members and accompanying guests, suited to the event and overall styling.'],
      ['Model Shoot', 'A camera-conscious makeup look for modelling and creative shoots, adapted to the brief, lighting and desired finish.']
    ];
    const categorySeeds = ['Bridal Makeup','Engagement Makeup','Party Makeup','Baby Shower Makeup','Pre-Wedding Makeup','Groom Makeup','Sider Makeup','Model Shoot','Makeup Videos'];
    const stamp = nowISO();
    return {
      business_settings: [{ id: '1', name: 'Shamit Sunil Vangule', introduction: 'I’m Shamit Sunil Vangule, a makeup artist trained in Makeup & Hairstyle at Aturen Hair & Makeup Artist, Mumbai. My portfolio features bridal, engagement, party and groom looks. My aim is to enhance your natural beauty.', experience: '', years_experience: null, courses: 'Makeup & Hairstyle Course', academy: 'Aturen Hair & Makeup Artist, Mumbai', qualifications: 'Certificate of Completion for Makeup & Hairstyle Course · 7 June 2025', email: 'Shamitvangule5@gmail.com', phone: '8591889120', instagram: 'https://www.instagram.com/Shamit_makeup_artist_2708/', whatsapp: '8591889120', profile_photo: {fileKey:'/static/uploads/shamit-profile.jpeg'}, logo: {fileKey:'/static/uploads/shamit-logo.jpeg'}, created_at: stamp, updated_at: stamp }],
      services: serviceSeeds.map(([name, description], i) => ({ id: uid(), name, description, display_order: i+1, is_active: true, created_at: stamp, updated_at: stamp })),
      gallery_categories: categorySeeds.map((name, i) => ({ id: uid(), name, display_order: i+1, is_active: true, created_at: stamp, updated_at: stamp })),
      gallery: [],
      reviews: []
    };
  };

  async function api(path, options = {}) {
    const response = await fetch(path, { credentials: 'same-origin', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }
  async function loadState() {
    const app = $('#app');
    const showBoot = message => { const p = app && app.querySelector('.boot-screen p'); if (p) p.textContent = message; };
    showBoot('Connecting to Shamit’s studio…');
    const me = await api('/api/auth/me');
    state.authenticated = !!me.authenticated;
    showBoot('Loading studio information…');
    state.db = await api(state.authenticated ? '/api/admin/state' : '/api/state');
    if (!state.db || typeof state.db !== 'object') throw new Error('The studio server returned an invalid response.');
    if (!(state.db.business_settings && state.db.business_settings.length)) state.db.business_settings = defaultState().business_settings;
    for (const key of ['business_settings','services','gallery_categories','gallery','reviews']) {
      if (!Array.isArray(state.db[key])) state.db[key] = [];
    }
    showBoot('Preparing the portfolio…');
  }
  async function persist() {
    if (!state.authenticated) throw new Error('Please sign in before changing studio records.');
    try {
      await api('/api/admin/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state.db) });
      return true;
    } catch (err) {
      console.error(err);
      try { state.db = await api('/api/admin/state'); } catch (_) { /* Keep the original error for the user. */ }
      throw new Error(err.message || 'Could not save to the studio database.');
    }
  }
  const isAuthed = () => !!state.authenticated;
  async function fileRecord(file) {
    const fd = new FormData(); fd.append('file', file);
    const record = await api('/api/admin/uploads', { method: 'POST', body: fd });
    return record;
  }
  async function deleteFile(fileKey) {
    if (!fileKey || !(String(fileKey).startsWith('/static/uploads/') || String(fileKey).startsWith('https://'))) return;
    await api('/api/admin/uploads', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileKey }) });
  }
  function fileURL(key) {
    if (!key) return Promise.resolve('');
    if (String(key).startsWith('/') || String(key).startsWith('https://')) return Promise.resolve(key);
    return Promise.resolve('');
  }

  function toast(message, type = 'success') {
    const region = $('#toast-region'); if (!region) return;
    const el = document.createElement('div'); el.className = `toast ${type === 'error' ? 'error' : ''}`; el.textContent = message; region.appendChild(el);
    setTimeout(() => el.remove(), 3600);
  }
  function setTheme() { document.documentElement.dataset.theme = state.theme; safeStorageSet('mas_theme', state.theme); }
  function themeButton() { return `<button class="icon-btn" type="button" data-action="toggle-theme" aria-label="Switch colour theme" title="Switch colour theme">${state.theme === 'dark' ? '☼' : '☾'}</button>`; }
  function adminIcon() { return `<a class="admin-shortcut" href="/admin/login" data-link aria-label="Admin login" title="Admin"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 3 19 6v5c0 4.6-2.7 8-7 10-4.3-2-7-5.4-7-10V6l7-3Z"/><path d="m9 12 2 2 4-4"/></svg></a>`; }
  function brandMarkup() { const key=(settings().logo && settings().logo.fileKey); return `<a href="/" data-link class="wordmark"><span class="brand-mark">${key?`<img data-brand-logo="${esc(key)}" alt="Shamit Makeup Artist logo">`:'S'}</span><span class="wordmark-text"><strong>Shamit</strong><small>MAKEUP ARTIST</small></span></a>`; }
  function hydrateBrandLogos() { $$('[data-brand-logo]').forEach(async img => { const url=await fileURL(img.dataset.brandLogo); if(url) img.src=url; }); }

  function publicHeader() {
    const links = [['/','HOME'],['/services','SERVICES'],['/work','WORK'],['/reviews','REVIEWS'],['/contact','CONTACT']];
    return `<header class="public-header"><div class="container nav-wrap">${brandMarkup()}<nav class="public-nav ${state.mobileNav ? 'open' : ''}" aria-label="Main navigation">${links.map(([url,label]) => `<a href="${url}" data-link class="${state.route===url?'active':''}">${label}</a>`).join('')}</nav><div class="nav-actions">${themeButton()}${adminIcon()}<button class="icon-btn mobile-menu-btn" data-action="toggle-mobile-nav" aria-label="Toggle navigation">${state.mobileNav ? '×' : '☰'}</button></div></div></header>`;
  }
  function footer() {
    const s = settings();
    const contact = [];
    if (has(s.phone)) contact.push(`<a href="tel:+${esc(internationalPhone(s.phone))}">Phone</a>`);
    if (has(s.email)) contact.push(`<a href="mailto:${esc(s.email)}">Email</a>`);
    if (has(s.instagram)) contact.push(`<a href="${esc(s.instagram)}" target="_blank" rel="noopener">Instagram</a>`);
    if (has(s.whatsapp)) contact.push(`<a href="https://wa.me/${esc(cleanPhone(s.whatsapp))}" target="_blank" rel="noopener">WhatsApp</a>`);
    return `<footer class="public-footer"><div class="container"><div class="footer-grid"><div>${brandMarkup()}<p class="muted small" style="max-width:290px;margin-top:18px">A thoughtful space for artistry, personal style and the moments worth remembering.</p></div><div class="footer-links"><span class="eyebrow">Explore</span><a href="/services" data-link>Services</a><a href="/work" data-link>Work & Portfolio</a><a href="/reviews" data-link>Reviews</a><a href="/contact" data-link>Contact</a></div><div class="footer-links"><span class="eyebrow">Get in touch</span>${contact.length ? contact.join('') : '<span class="muted small">Contact details will appear here once added.</span>'}</div></div><div class="footer-bottom"><span>© ${new Date().getFullYear()} Shamit Makeup Artist</span><span>Made with care · All rights reserved</span></div></div></footer>`;
  }
  function whatsappURL(message) { const n = internationalPhone(settings().whatsapp); return n ? `https://wa.me/${encodeURIComponent(n)}?text=${encodeURIComponent(message)}` : ''; }
  function whatsappButton(label, message, cls = 'btn') {
    const url = whatsappURL(message);
    return url ? `<a class="${cls}" href="${url}" target="_blank" rel="noopener">${esc(label)}</a>` : `<button class="${cls}" type="button" disabled title="Add a WhatsApp number in Business Settings">${esc(label)}</button>`;
  }
  function activeServices() { return serviceRows().filter(x => x.is_active); }
  function homePage() {
    const s = settings(); const name = s.name || 'Your Name Here'; const photo = (s.profile_photo && s.profile_photo.fileKey);
    // Render the seeded portrait directly in the HTML. Do not depend on a later async
    // hydration step to replace the placeholder: this avoids a visible placeholder
    // flashing/overlapping the top edge of the portrait on slower browser loads.
    const profileMarkup = photo
      ? `<img id="home-profile-img" class="home-profile-photo" src="${esc(photo)}" alt="${esc(name)} — makeup artist" loading="eager" fetchpriority="high" onerror="this.hidden=true;document.getElementById('home-profile-fallback').hidden=false">`
      : `<div id="home-profile-placeholder" class="photo-placeholder"><span class="placeholder-orbit">M</span><p>Your artist portrait will appear here once uploaded.</p></div>`;
    const profileFallback = photo
      ? `<div id="home-profile-fallback" class="photo-placeholder" hidden><span class="placeholder-orbit">M</span><p>Portrait unavailable. Update it in Admin → Business Settings.</p></div>`
      : '';
    const training = [ ['01','Experience',s.experience], ['02','Courses',s.courses], ['03','Academy',s.academy], ['04','Qualifications',s.qualifications] ].filter(x => has(x[2]));
    const rows = activeServices().map((x,i) => `<div class="ledger-row"><span class="ledger-number">${num(i+1)}</span><div class="ledger-name">${esc(x.name)}</div><div class="ledger-description">${esc(x.description)}</div><div class="ledger-actions">${whatsappButton('Enquire',`Hello, I would like to enquire about ${x.name}.`, 'text-link')}</div></div>`).join('');
    return `<main><section class="container home-hero"><div class="hero-copy"><div class="eyebrow">Enhance Your Natural Beauty</div><h1 class="display">${esc(name)}<br><em>Makeup Artist</em></h1><p class="lead">${has(s.introduction) ? esc(s.introduction) : 'A little introduction is on its way. Please check back soon.'}</p><div class="hero-actions">${whatsappButton('Book appointment','Hello, I would like to enquire about booking a makeup appointment.')}<a class="btn secondary" href="/work" data-link>View my work</a></div><div class="hero-note">Thoughtful looks, made for your moments</div></div><div class="hero-visual"><div class="arch-frame">${profileMarkup}${profileFallback}</div>${has(s.years_experience) ? `<div class="experience-stamp"><strong>${esc(s.years_experience)}+</strong><span>Years of experience</span></div>` : ''}</div></section><section class="home-intro"><div class="container"><div class="eyebrow">Shamit Makeup Artist</div><h2 class="section-title">Enhance your natural beauty.</h2><p class="lead">Every occasion is different. Your makeup should feel like you — considered, comfortable and beautifully finished.</p></div></section>${training.length ? `<section class="container training-section"><div class="section-heading-row"><div><div class="eyebrow">The journey</div><h2 class="section-title">Training & experience</h2></div></div><div class="training-grid">${training.map(([n,label,value]) => `<article class="training-card"><span>${n}</span><h3>${label}</h3><p>${esc(value)}</p></article>`).join('')}</div></section>` : ''}<section class="container service-preview"><div class="section-heading-row"><div><div class="eyebrow">A little of what we do</div><h2 class="section-title">Services</h2></div><a class="text-link" href="/services" data-link>Explore all services ↗</a></div><div class="ledger">${rows || '<div class="empty-state"><div class="empty-symbol">M</div><h3>Services are being prepared</h3><p>Please visit again soon.</p></div>'}</div></section></main>`;
  }
  function servicesPage() {
    const rows = activeServices().map((x,i) => `<div class="ledger-row"><span class="ledger-number">${num(i+1)}</span><div class="ledger-name">${esc(x.name)}</div><div class="ledger-description">${esc(x.description)}</div><div class="ledger-actions">${whatsappButton('Inquiry',`Hello, I would like to enquire about your ${x.name} service.`, 'btn ghost small-btn')}${whatsappButton('Booking',`Hello, I am interested in booking the ${x.name} service. Please share availability.`, 'btn secondary small-btn')}</div></div>`).join('');
    return `<main class="container"><section class="inner-hero"><div class="eyebrow">Thoughtfully created for you</div><h1 class="page-title">Our Services</h1><p class="lead">Looks for celebrations, milestones and everything in between.</p></section><div class="ledger service-ledger">${rows || '<div class="empty-state"><h3>No services to display yet</h3><p>Services will appear here once they are added to the studio.</p></div>'}</div><div class="scroll-contact">SCROLL DOWN FOR CONTACT DETAILS<span>⌄</span></div></main>`;
  }
  function galleryCard(item) {
    const src = (item.media && item.media.fileKey);
    if (src) fileURL(src).then(url => { const el = document.querySelector(`[data-media-key="${CSS.escape(src)}"]`); if (el && url && !el.src) el.src = url; });
    const media = item.media_type === 'Video'
      ? `<video data-media-key="${esc(src)}" muted playsinline preload="metadata"></video><span class="video-play">▶</span>`
      : `<img data-media-key="${esc(src)}" alt="${esc(item.name)}" loading="lazy">`;
    return `<button type="button" class="gallery-item" data-action="open-lightbox" data-id="${esc(item.id)}">${media}<span class="gallery-overlay"><strong>${esc(item.name || categoryName(item.category_id))}</strong><small>${esc(categoryName(item.category_id))}</small></span></button>`;
  }
  function workPage() {
    const activeCats = categoryRows().filter(c => c.is_active);
    const items = galleryRows().filter(g => g.is_published && (state.workFilter === 'all' || g.category_id === state.workFilter));
    return `<main class="container"><section class="inner-hero"><div class="eyebrow">Selected looks from Shamit’s portfolio</div><h1 class="page-title">The Work</h1><p class="lead">A look through the studio portfolio.</p></section><div class="filter-pills"><button class="pill ${state.workFilter==='all'?'active':''}" data-action="filter-work" data-filter="all">All work</button>${activeCats.map(c => `<button class="pill ${state.workFilter===c.id?'active':''}" data-action="filter-work" data-filter="${esc(c.id)}">${esc(c.name)}</button>`).join('')}</div>${items.length ? `<section class="masonry" aria-label="Portfolio gallery">${items.map(galleryCard).join('')}</section>` : `<div class="empty-state"><div class="empty-symbol">✧</div><h3>Beautiful work is on its way</h3><p>There are no portfolio pieces to show here just yet. Please check back soon.</p></div>`}</main>`;
  }
  function reviewCard(r) {
    const initial = esc((r.name || '?').trim().charAt(0).toUpperCase());
    const avatar = (r.photo && r.photo.fileKey) ? `<span class="avatar"><img data-review-photo="${esc(r.photo.fileKey)}" alt="${esc(r.name)}"></span>` : `<span class="avatar">${initial}</span>`;
    if ((r.photo && r.photo.fileKey)) fileURL(r.photo.fileKey).then(url => { const im = document.querySelector(`[data-review-photo="${CSS.escape(r.photo.fileKey)}"]`); if (im && url) im.src = url; });
    return `<article class="review-card"><div class="stars" aria-label="${r.rating} out of 5 stars">${'★'.repeat(r.rating)}${'☆'.repeat(5-r.rating)}</div><p class="review-feedback">“${esc(r.feedback)}”</p><div class="review-author">${avatar}<div><strong>${esc(r.name)}</strong><small>${esc(niceDate(r.review_date))}</small></div></div></article>`;
  }
  function reviewsPage() {
    const approved = reviewRows().filter(r => r.status === 'Approved');
    return `<main class="container"><section class="inner-hero"><div class="eyebrow">Kind words</div><h1 class="page-title">Client Reviews</h1><p class="lead">A few words shared by the people who have visited the studio.</p><div style="margin-top:25px"><button class="btn" data-action="write-review">Write a review</button></div></section>${approved.length ? `<section class="review-grid">${approved.map(reviewCard).join('')}</section>` : `<div class="empty-state"><div class="empty-symbol">♡</div><h3>Your words will live here</h3><p>There are no approved reviews yet. You are welcome to share your experience with the studio.</p><div style="margin-top:20px"><button class="btn secondary" data-action="write-review">Write a review</button></div></div>`}</main>`;
  }
  function contactPage() {
    const s = settings(); const cards = [];
    if (has(s.phone)) cards.push(`<article class="contact-card"><span class="contact-icon">⌕</span><div><h3>Phone</h3><p>${esc(s.phone)}</p></div><a href="tel:+${esc(internationalPhone(s.phone))}">Call the studio ↗</a></article>`);
    if (has(s.email)) cards.push(`<article class="contact-card"><span class="contact-icon">✉</span><div><h3>Email</h3><p>${esc(s.email)}</p></div><a href="mailto:${esc(s.email)}">Send an email ↗</a></article>`);
    if (has(s.instagram)) cards.push(`<article class="contact-card"><span class="contact-icon">◎</span><div><h3>Instagram</h3><p>${esc(instagramHandle(s.instagram))}</p></div><a href="${esc(s.instagram)}" target="_blank" rel="noopener">Visit profile ↗</a></article>`);
    if (has(s.whatsapp)) cards.push(`<article class="contact-card"><span class="contact-icon">◌</span><div><h3>WhatsApp</h3><p>Send an inquiry or booking question</p></div><a href="${whatsappURL('Hello, I am a customer interested in your makeup services. I would like to know more about your services and booking availability.')}" target="_blank" rel="noopener">Message on WhatsApp ↗</a></article>`);
    return `<main class="container"><section class="inner-hero"><div class="eyebrow">We would love to hear from you</div><h1 class="page-title">Get in Touch</h1><p class="lead">For enquiries, appointments and more information, reach out through the available contact details.</p></section>${cards.length ? `<section class="contact-grid">${cards.join('')}</section>` : `<div class="empty-state"><div class="empty-symbol">✉</div><h3>Contact details coming soon</h3><p>The studio's contact information has not been added yet. Please check back later.</p></div>`}</main>`;
  }

  function loginPage() {
    return `<main class="auth-layout"><section class="auth-brand-panel">${brandMarkup()}<div class="auth-tagline"><div class="eyebrow">The studio, behind the scenes</div><h1>Welcome back<br><em>to your space.</em></h1><p>Manage your portfolio, services and studio details with a little more ease.</p></div><span class="small">A private studio workspace</span></section><section class="auth-form-side"><form class="auth-form" data-form="login"><div class="eyebrow">Administrator access</div><h2>Sign in</h2><p>Sign in to manage Shamit’s studio website and portfolio.</p><div class="field"><label for="login-email">Email address</label><input id="login-email" name="email" type="email" autocomplete="username" required placeholder="you@example.com"></div><div class="field"><label for="login-password">Password</label><input id="login-password" name="password" type="password" autocomplete="current-password" required placeholder="Enter password"></div><button class="btn" type="submit">Sign in to admin</button></form><form class="auth-form" data-form="setup" style="margin-top:28px"><div class="eyebrow">First-time setup</div><h2>Create admin account</h2><p>One-time setup for the studio owner. Use your own private password (at least 12 characters).</p><div class="field"><label for="setup-email">Admin email</label><input id="setup-email" name="email" type="email" required value="atharvasarode112005@gmail.com"></div><div class="field"><label for="setup-password">Create password</label><input id="setup-password" name="password" type="password" minlength="12" autocomplete="new-password" required></div><div class="field"><label for="setup-token">One-time setup key</label><input id="setup-token" name="setup_token" type="password" autocomplete="off" required></div><button class="btn" type="submit">Create account and sign in</button></form><p class="small" style="margin-top:22px"><a class="text-link" href="/" data-link>← Back to website</a></p></section></main>`;
  }
  function adminLink(path, label, icon, active) { return `<a href="${path}" data-link class="${active?'active':''}"><span class="nav-icon">${icon}</span>${label}</a>`; }
  function adminShell(content) {
    const route = state.route;
    const active = (prefix) => route === prefix || route.startsWith(prefix + '/');
    return `<div class="admin-layout"><div class="mobile-overlay ${state.adminSidebar?'show':''}" data-action="close-admin-sidebar"></div><aside class="admin-sidebar ${state.adminSidebar?'open':''}"><div>${brandMarkup()}</div><div class="sidebar-label">Studio</div><nav class="sidebar-nav">${adminLink('/admin','Dashboard','▦',route==='/admin')}${adminLink('/admin/reviews','Reviews','♡',active('/admin/reviews'))}${adminLink('/admin/work','Work / Portfolio','▧',active('/admin/work'))}</nav><div class="sidebar-label">Website</div><nav class="sidebar-nav">${adminLink('/admin/settings','Business Settings','⚙',active('/admin/settings'))}${adminLink('/admin/services','Services','☷',active('/admin/services'))}${adminLink('/admin/categories','Work Categories','◇',active('/admin/categories'))}</nav><div class="sidebar-bottom"><nav class="sidebar-nav">${adminLink('/','View website','↗',false)}</nav><div class="user-menu"><span class="avatar">A</span><div><strong>Admin</strong><small>Studio administrator</small></div><button class="icon-btn" data-action="logout" title="Sign out" aria-label="Sign out">↪</button></div></div></aside><section class="admin-main"><header class="admin-topbar"><div style="display:flex;align-items:center;gap:12px"><button class="icon-btn admin-mobile-menu" data-action="toggle-admin-sidebar" aria-label="Open admin menu">☰</button><span class="crumb">Studio workspace <span class="muted">/ ${esc(route.split('/').filter(Boolean).slice(1).join(' / ') || 'Dashboard')}</span></span></div><div class="admin-top-actions">${themeButton()}<span class="small muted">SQLite · Connected</span></div></header><div class="admin-content">${content}</div></section></div>`;
  }
  function adminHead(title, subtitle, action = '') { return `<div class="admin-page-head"><div><h1>${title}</h1><p>${subtitle}</p></div>${action}</div>`; }
  function adminDemoBanner() { return `<div class="demo-banner"><span>✧</span><span><strong>SQLite database connected:</strong> studio records are saved in the local database and uploaded originals are kept in this project’s uploads folder. Before public hosting, configure a persistent hosted database and change the demo admin password.</span></div>`; }
  function dashboardPage() {
    const published = state.db.gallery.filter(g => g.is_published).length;
    const pending = state.db.reviews.filter(r => r.status === 'Pending').length;
    const services = activeServices().length;
    const latest = reviewRows().filter(r => r.status === 'Pending').slice(0,5);
    return adminShell(`${adminHead('Dashboard','A live overview of your studio website.')} ${adminDemoBanner()}<section class="stats-grid"><article class="stat-card"><span>Media published</span><strong>${published}</strong></article><article class="stat-card"><span>Reviews awaiting approval</span><strong>${pending}</strong></article><article class="stat-card"><span>Services on website</span><strong>${services}</strong></article></section><section class="panel"><div class="panel-head"><h2>Latest pending reviews</h2><a class="text-link" href="/admin/reviews" data-link>View all ↗</a></div>${latest.length ? `<div class="table-wrap"><table class="ledger-table"><thead><tr><th>No.</th><th>Customer</th><th>Rating</th><th>Submitted</th><th></th></tr></thead><tbody>${latest.map((r,i)=>`<tr><td class="number-cell">${num(i+1)}</td><td><span class="row-title">${esc(r.name)}</span></td><td>${'★'.repeat(r.rating)}${'☆'.repeat(5-r.rating)}</td><td>${esc(niceDate(r.review_date))}</td><td><a class="text-link" href="/admin/reviews/${r.id}" data-link>Review ↗</a></td></tr>`).join('')}</tbody></table></div>` : `<div class="admin-empty"><strong>All caught up</strong>No reviews are waiting for approval.</div>`}</section>`);
  }

  function pagination(items, key) {
    const page = state.pagination[key] || 1; const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE)); const safe = Math.min(page, pages); state.pagination[key] = safe;
    return { rows: items.slice((safe-1)*PAGE_SIZE, safe*PAGE_SIZE), page: safe, pages, total: items.length };
  }
  function paginationMarkup(p, key) { return `<div class="pagination"><span>Showing ${p.total ? (p.page-1)*PAGE_SIZE+1 : 0}–${Math.min(p.page*PAGE_SIZE,p.total)} of ${p.total}</span><div><button data-action="page-prev" data-key="${key}" ${p.page<=1?'disabled':''}>Previous</button><button data-action="page-next" data-key="${key}" data-pages="${p.pages}" ${p.page>=p.pages?'disabled':''}>Next</button></div></div>`; }
  function searchToolbar(placeholder, extra = '') { return `<div class="toolbar"><input class="search-input" type="search" placeholder="${esc(placeholder)}" value="${esc(state.searchValue || '')}" data-search="${esc(state.route)}">${extra}</div>`; }
  function serviceListPage() {
    const path = state.route; const q = (state.searchValue || '').toLowerCase(); const rows = serviceRows().filter(x => `${x.name} ${x.description}`.toLowerCase().includes(q)); const p = pagination(rows, 'services');
    return adminShell(`${adminHead('Services','Manage the service list shown on your public website.', '<button class="btn" data-action="new-service">＋ Add service</button>')} ${adminDemoBanner()}<section class="panel">${searchToolbar('Search services')}<div class="table-wrap"><table class="ledger-table"><thead><tr><th>No.</th><th>Service name</th><th>Description</th><th>Order</th><th>Status</th><th></th></tr></thead><tbody>${p.rows.map((r,i)=>`<tr><td class="number-cell">${num((p.page-1)*PAGE_SIZE+i+1)}</td><td><span class="row-title">${esc(r.name)}</span></td><td>${esc(r.description.slice(0,85))}${r.description.length>85?'…':''}</td><td>${r.display_order}</td><td><span class="badge ${r.is_active?'active':'inactive'}">${r.is_active?'Active':'Inactive'}</span></td><td><a class="text-link" href="/admin/services/${r.id}" data-link>Open ↗</a></td></tr>`).join('')}</tbody></table></div>${p.total ? paginationMarkup(p,'services') : '<div class="admin-empty"><strong>No services found</strong>Create a service or adjust your search.</div>'}</section>`);
  }
  function categoryListPage() {
    const q = (state.searchValue || '').toLowerCase(); const rows = categoryRows().filter(x => x.name.toLowerCase().includes(q)); const p = pagination(rows, 'categories');
    return adminShell(`${adminHead('Work Categories','Organise the filters shown in your portfolio.', '<button class="btn" data-action="new-category">＋ Add category</button>')} ${adminDemoBanner()}<section class="panel">${searchToolbar('Search categories')}<div class="table-wrap"><table class="ledger-table"><thead><tr><th>No.</th><th>Category</th><th>Order</th><th>Status</th><th></th></tr></thead><tbody>${p.rows.map((r,i)=>`<tr><td class="number-cell">${num((p.page-1)*PAGE_SIZE+i+1)}</td><td><span class="row-title">${esc(r.name)}</span></td><td>${r.display_order}</td><td><span class="badge ${r.is_active?'active':'inactive'}">${r.is_active?'Active':'Inactive'}</span></td><td><a class="text-link" href="/admin/categories/${r.id}" data-link>Open ↗</a></td></tr>`).join('')}</tbody></table></div>${p.total ? paginationMarkup(p,'categories') : '<div class="admin-empty"><strong>No categories found</strong>Create a category or adjust your search.</div>'}</section>`);
  }
  function recordNotFound(kind) { return adminShell(`${adminHead(`${kind} not found`,'This record may have been removed.','<a class="btn secondary" href="/admin" data-link>Back to dashboard</a>')}<div class="admin-empty"><strong>Record unavailable</strong>The item could not be found in the local demo data.</div>`); }
  function serviceRecord(id) {
    const r = state.db.services.find(x=>x.id===id); if(!r) return recordNotFound('Service');
    return adminShell(`${adminHead('Service details','Edit how this service appears on the public website.',`<button class="btn danger" data-action="delete-service" data-id="${r.id}">Delete</button>`)} ${adminDemoBanner()}<section class="settings-section admin-record"><form data-form="save-service" data-id="${r.id}"><div class="form-grid"><div class="field full"><label>Service name</label><input name="name" required maxlength="90" value="${esc(r.name)}"></div><div class="field full"><label>Description</label><textarea name="description" required maxlength="500">${esc(r.description)}</textarea></div><div class="field"><label>Display order</label><input type="number" name="display_order" min="1" value="${r.display_order}" required></div><div class="field"><label>Status</label><select name="is_active"><option value="true" ${r.is_active?'selected':''}>Active</option><option value="false" ${!r.is_active?'selected':''}>Inactive</option></select></div></div><div class="form-actions"><a href="/admin/services" data-link class="btn ghost">Cancel</a><button class="btn" type="submit">Save changes</button></div></form></section>`);
  }
  function categoryRecord(id) {
    const r = state.db.gallery_categories.find(x=>x.id===id); if(!r) return recordNotFound('Category');
    return adminShell(`${adminHead('Category details','Edit the portfolio category and its display order.',`<button class="btn danger" data-action="delete-category" data-id="${r.id}">Delete</button>`)} ${adminDemoBanner()}<section class="settings-section admin-record"><form data-form="save-category" data-id="${r.id}"><div class="form-grid"><div class="field full"><label>Category name</label><input name="name" required maxlength="90" value="${esc(r.name)}"></div><div class="field"><label>Display order</label><input type="number" name="display_order" min="1" value="${r.display_order}" required></div><div class="field"><label>Status</label><select name="is_active"><option value="true" ${r.is_active?'selected':''}>Active</option><option value="false" ${!r.is_active?'selected':''}>Inactive</option></select></div></div><div class="form-actions"><a href="/admin/categories" data-link class="btn ghost">Cancel</a><button class="btn" type="submit">Save changes</button></div></form></section>`);
  }
  function settingsPage() {
    const s = settings();
    const profilePreview = (s.profile_photo && s.profile_photo.fileKey) ? `<div class="upload-preview" id="profile-preview"><span>Current profile photo</span><img id="profile-current" alt="Current profile photo"></div>` : '<div class="field-hint">No profile photo uploaded yet.</div>';
    const logoPreview = (s.logo && s.logo.fileKey) ? `<div class="upload-preview" id="logo-preview"><span>Current logo</span><img id="logo-current" alt="Current logo"></div>` : '<div class="field-hint">No logo uploaded yet.</div>';
    const html = adminShell(`${adminHead('Business Settings','Keep your public studio details up to date.')} ${adminDemoBanner()}<form data-form="save-settings" class="settings-sections"><section class="settings-section"><h2>Profile</h2><div class="form-grid"><div class="field full"><label>Artist name</label><input name="name" required value="${esc(s.name)}" placeholder="Your Name Here"></div><div class="field full"><label>Introduction</label><textarea name="introduction" placeholder="Add a personal introduction…">${esc(s.introduction)}</textarea></div><div class="field"><label>Profile photo</label><input type="file" name="profile_photo" accept="image/jpeg,image/png,image/webp"><span class="field-hint">JPG, PNG or WEBP. Original quality is retained.</span>${profilePreview}</div><div class="field"><label>Logo</label><input type="file" name="logo" accept="image/jpeg,image/png,image/webp"><span class="field-hint">JPG, PNG or WEBP. Original quality is retained.</span>${logoPreview}</div><div class="field"><label><input type="checkbox" name="remove_profile_photo" style="width:auto;min-height:auto"> Remove current profile photo</label></div><div class="field"><label><input type="checkbox" name="remove_logo" style="width:auto;min-height:auto"> Remove current logo</label></div></div></section><section class="settings-section"><h2>Experience & Training</h2><div class="form-grid"><div class="field"><label>Experience</label><textarea name="experience">${esc(s.experience)}</textarea></div><div class="field"><label>Years of experience</label><input type="number" min="0" max="80" name="years_experience" value="${has(s.years_experience)?esc(s.years_experience):''}" placeholder="Optional"></div><div class="field"><label>Courses</label><textarea name="courses">${esc(s.courses)}</textarea></div><div class="field"><label>Academy</label><textarea name="academy">${esc(s.academy)}</textarea></div><div class="field full"><label>Qualifications</label><textarea name="qualifications">${esc(s.qualifications)}</textarea></div></div></section><section class="settings-section"><h2>Contact Details</h2><div class="form-grid"><div class="field"><label>Email</label><input type="email" name="email" value="${esc(s.email)}"></div><div class="field"><label>Phone</label><input name="phone" value="${esc(s.phone)}"></div><div class="field"><label>Instagram profile URL</label><input type="url" name="instagram" value="${esc(s.instagram)}" placeholder="https://instagram.com/…"></div><div class="field"><label>WhatsApp number</label><input name="whatsapp" value="${esc(s.whatsapp)}" placeholder="Country code + number"></div></div><p class="field-hint">WhatsApp buttons on the public site stay disabled until a number is added.</p></section><div class="form-actions"><button class="btn" type="submit">Save business settings</button></div></form>`);
    setTimeout(async()=>{ const p=$('#profile-current'); const l=$('#logo-current'); if(p && (s.profile_photo && s.profile_photo.fileKey)) p.src=await fileURL(s.profile_photo.fileKey); if(l && (s.logo && s.logo.fileKey)) l.src=await fileURL(s.logo.fileKey); },0);
    return html;
  }
  function workAdminPage() {
    const q=(state.searchValue||'').toLowerCase(); const filterCat=state.workAdminCategory||'all'; const pub=state.workAdminPublished||'all';
    const items=galleryRows().filter(x=>`${x.name} ${x.description}`.toLowerCase().includes(q)&&(filterCat==='all'||x.category_id===filterCat)&&(pub==='all'||(pub==='published'?x.is_published:!x.is_published)));
    const cats=categoryRows();
    const cards=items.map((g,i)=>`<article class="gallery-admin-card"><div class="gallery-admin-media">${g.media_type==='Video'?`<video data-admin-video="${esc(g.id)}" muted preload="metadata"></video>`:`<img data-admin-image="${esc(g.id)}" alt="${esc(g.name)}">`}</div><div class="gallery-admin-body"><h3>${esc(g.name)}</h3><p>${esc(categoryName(g.category_id))} · ${g.media_type}</p><div class="gallery-admin-controls"><span class="badge ${g.is_published?'published':'unpublished'}">${g.is_published?'Published':'Hidden'}</span><div><button data-action="toggle-publish" data-id="${g.id}">${g.is_published?'Unpublish':'Publish'}</button><button data-action="move-gallery" data-id="${g.id}" data-dir="up" title="Move up">↑</button><button data-action="move-gallery" data-id="${g.id}" data-dir="down" title="Move down">↓</button><a href="/admin/work/${g.id}" data-link>Edit</a></div></div></div></article>`).join('');
    const html=adminShell(`${adminHead('Work / Portfolio','Upload, organise and publish your studio work.', '<button class="btn" data-action="upload-gallery">＋ Upload media</button>')} ${adminDemoBanner()}<div class="toolbar"><input class="search-input" type="search" placeholder="Search portfolio" data-search="/admin/work"><select data-change="work-category"><option value="all">All categories</option>${cats.map(c=>`<option value="${c.id}" ${filterCat===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select><select data-change="work-published"><option value="all">All visibility</option><option value="published" ${pub==='published'?'selected':''}>Published</option><option value="hidden" ${pub==='hidden'?'selected':''}>Hidden</option></select></div>${items.length?`<section class="gallery-admin-grid">${cards}</section>`:'<div class="admin-empty"><strong>No portfolio items yet</strong>Upload photos or videos to start building your gallery.</div>'}`);
    setTimeout(async()=>{ for(const g of items){const el=document.querySelector(`[data-admin-${g.media_type==='Video'?'video':'image'}="${CSS.escape(g.id)}"]`); if(el && (g.media && g.media.fileKey)) el.src=await fileURL(g.media.fileKey);} },0);
    return html;
  }
  function galleryRecord(id) {
    const g=state.db.gallery.find(x=>x.id===id); if(!g) return recordNotFound('Portfolio item');
    const cats=categoryRows();
    const html=adminShell(`${adminHead('Portfolio item','Preview and manage this work.',`<button class="btn secondary" data-action="toggle-publish" data-id="${g.id}">${g.is_published?'Unpublish':'Publish'}</button><button class="btn danger" data-action="delete-gallery" data-id="${g.id}">Delete</button>`)} ${adminDemoBanner()}<section class="settings-section admin-record">${g.media_type==='Video'?`<video class="record-preview" id="gallery-record-preview" controls></video>`:`<img class="record-preview" id="gallery-record-preview" alt="${esc(g.name)}">`}<form data-form="save-gallery" data-id="${g.id}"><div class="form-grid"><div class="field full"><label>Title</label><input name="name" required value="${esc(g.name)}"></div><div class="field full"><label>Description</label><textarea name="description">${esc(g.description)}</textarea></div><div class="field"><label>Category</label><select name="category_id" required>${cats.map(c=>`<option value="${c.id}" ${c.id===g.category_id?'selected':''}>${esc(c.name)}</option>`).join('')}</select></div><div class="field"><label>Display order</label><input type="number" name="display_order" min="1" value="${g.display_order}" required></div><div class="field full"><label>Replace media (optional)</label><input type="file" name="media" accept=".jpg,.jpeg,.png,.webp,.mp4,.mov,image/jpeg,image/png,image/webp,video/mp4,video/quicktime"></div><div class="field full"><label class="check-row"><input type="checkbox" name="is_published" ${g.is_published?'checked':''}> Published on public website</label></div></div><div class="form-actions"><a href="/admin/work" data-link class="btn ghost">Back to portfolio</a><button class="btn" type="submit">Save changes</button></div></form></section>`);
    setTimeout(async()=>{const el=$('#gallery-record-preview'); if(el && (g.media && g.media.fileKey)) el.src=await fileURL(g.media.fileKey);},0);
    return html;
  }
  function reviewsAdminPage() {
    const filter=state.reviewFilter||'all'; const q=(state.searchValue||'').toLowerCase();
    const all=reviewRows().filter(r=>(filter==='all'||r.status===filter)&&`${r.name} ${r.feedback}`.toLowerCase().includes(q)); const p=pagination(all,'reviews');
    const pills=['all','Pending','Approved','Rejected'];
    return adminShell(`${adminHead('Reviews','Moderate customer feedback before it appears on the website.', '<button class="btn" data-action="admin-add-review">＋ Add review</button>')} ${adminDemoBanner()}<section class="panel"><div class="filter-pills" style="justify-content:flex-start;margin:0 0 18px">${pills.map(x=>`<button class="pill ${filter===x?'active':''}" data-action="filter-reviews" data-filter="${x}">${x==='all'?'All':x}</button>`).join('')}</div>${searchToolbar('Search customer or feedback')}<div class="table-wrap"><table class="ledger-table"><thead><tr><th>No.</th><th>Customer</th><th>Rating</th><th>Review date</th><th>Status</th><th>Actions</th></tr></thead><tbody>${p.rows.map((r,i)=>`<tr><td class="number-cell">${num((p.page-1)*PAGE_SIZE+i+1)}</td><td><span class="row-title">${esc(r.name)}</span></td><td>${'★'.repeat(r.rating)}${'☆'.repeat(5-r.rating)}</td><td>${esc(niceDate(r.review_date))}</td><td><span class="badge ${r.status.toLowerCase()}">${r.status}</span></td><td><div class="table-actions"><a href="/admin/reviews/${r.id}" data-link>Open</a>${r.status!=='Approved'?`<button data-action="review-status" data-id="${r.id}" data-status="Approved">Approve</button>`:''}${r.status!=='Rejected'?`<button data-action="review-status" data-id="${r.id}" data-status="Rejected">Reject</button>`:''}</div></td></tr>`).join('')}</tbody></table></div>${p.total?paginationMarkup(p,'reviews'):'<div class="admin-empty"><strong>No reviews found</strong>Customer reviews will appear here when submitted.</div>'}</section>`);
  }
  function reviewRecord(id) {
    const r=state.db.reviews.find(x=>x.id===id); if(!r) return recordNotFound('Review');
    const html=adminShell(`${adminHead('Review details','Review customer feedback and choose whether to publish it.',`<button class="btn danger" data-action="delete-review" data-id="${r.id}">Delete</button>`)} ${adminDemoBanner()}<section class="settings-section admin-record"><div class="eyebrow">${esc(r.status)} · ${esc(niceDate(r.review_date))}</div><h2 style="font:500 2.2rem var(--font-display)">${esc(r.name)}</h2><p class="stars">${'★'.repeat(r.rating)}${'☆'.repeat(5-r.rating)}</p><blockquote style="margin:10px 0 25px;font:400 1.5rem/1.35 var(--font-display)">“${esc(r.feedback)}”</blockquote>${(r.photo && r.photo.fileKey)?'<img id="review-record-photo" class="record-preview" alt="Customer review photo">':''}<form data-form="save-review" data-id="${r.id}"><div class="form-grid"><div class="field"><label>Customer name</label><input name="name" value="${esc(r.name)}" required></div><div class="field"><label>Rating</label><select name="rating">${[5,4,3,2,1].map(n=>`<option value="${n}" ${r.rating===n?'selected':''}>${n} / 5</option>`).join('')}</select></div><div class="field full"><label>Feedback</label><textarea name="feedback" required>${esc(r.feedback)}</textarea></div><div class="field"><label>Status</label><select name="status">${['Pending','Approved','Rejected'].map(x=>`<option ${r.status===x?'selected':''}>${x}</option>`).join('')}</select></div><div class="field"><label>Review date</label><input type="date" name="review_date" value="${esc((r.review_date||'').slice(0,10))}"></div><div class="field full"><label>Replace photo (optional)</label><input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></div></div><div class="form-actions"><a href="/admin/reviews" class="btn ghost" data-link>Back to reviews</a><button class="btn" type="submit">Save changes</button></div></form><div class="form-actions" style="justify-content:flex-start"><button class="btn secondary" data-action="review-status" data-id="${r.id}" data-status="Approved">Approve</button><button class="btn ghost" data-action="review-status" data-id="${r.id}" data-status="Rejected">Reject</button></div></section>`);
    if((r.photo && r.photo.fileKey)) setTimeout(async()=>{const el=$('#review-record-photo'); if(el) el.src=await fileURL(r.photo.fileKey);},0);
    return html;
  }
  function adminPage() {
    if (!isAuthed()) { if (state.route !== '/admin/login') navigate('/admin/login', true); return loginPage(); }
    if (state.route === '/admin' || state.route === '/admin/') return dashboardPage();
    if (state.route === '/admin/settings') return settingsPage();
    if (state.route === '/admin/services') return serviceListPage();
    if (state.route.startsWith('/admin/services/')) return serviceRecord(state.route.split('/')[3]);
    if (state.route === '/admin/categories') return categoryListPage();
    if (state.route.startsWith('/admin/categories/')) return categoryRecord(state.route.split('/')[3]);
    if (state.route === '/admin/work') return workAdminPage();
    if (state.route.startsWith('/admin/work/')) return galleryRecord(state.route.split('/')[3]);
    if (state.route === '/admin/reviews') return reviewsAdminPage();
    if (state.route.startsWith('/admin/reviews/')) return reviewRecord(state.route.split('/')[3]);
    return adminShell(`${adminHead('Page not found','This studio page does not exist.','<a class="btn secondary" href="/admin" data-link>Dashboard</a>')}`);
  }

  function openDialog(title, body, className = '') {
    let d = $('#app-dialog'); if (!d) { d = document.createElement('dialog'); d.id='app-dialog'; document.body.appendChild(d); }
    d.className = className;
    d.innerHTML = `<div class="dialog-head"><h2>${title}</h2><button class="icon-btn" type="button" data-action="close-dialog" aria-label="Close dialog">×</button></div><div class="dialog-body">${body}</div>`;
    if (!d.open) { if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', ''); }
    return d;
  }
  function closeDialog() { const d=$('#app-dialog'); if(d && d.open) d.close(); }
  function reviewDialog() {
    state.reviewRating=5;
    openDialog('Share your experience', `<form data-form="public-review"><div class="form-grid"><div class="field full"><label>Your name</label><input name="name" required maxlength="80" placeholder="Your name"></div><div class="field full"><label>Your rating</label><div class="star-picker" role="group" aria-label="Choose a rating">${[1,2,3,4,5].map(n=>`<button type="button" data-action="set-rating" data-rating="${n}" class="${n<=5?'selected':''}" aria-label="${n} stars">★</button>`).join('')}</div><input type="hidden" name="rating" value="5"></div><div class="field full"><label>Your feedback</label><textarea name="feedback" required maxlength="1200" placeholder="Tell us about your experience…"></textarea></div><div class="field full"><label>Photo (optional)</label><input type="file" name="photo" accept="image/jpeg,image/png,image/webp"><span class="field-hint">Optional JPG, PNG or WEBP image.</span></div></div><div class="form-actions"><button class="btn ghost" type="button" data-action="close-dialog">Cancel</button><button class="btn" type="submit">Submit review</button></div></form>`);
  }
  function serviceDialog() {
    openDialog('Add a service', `<form data-form="create-service"><div class="form-grid"><div class="field full"><label>Service name</label><input name="name" required maxlength="90"></div><div class="field full"><label>Description</label><textarea name="description" required maxlength="500"></textarea></div><div class="field"><label>Display order</label><input type="number" name="display_order" min="1" value="${state.db.services.length+1}" required></div><div class="field"><label>Status</label><select name="is_active"><option value="true">Active</option><option value="false">Inactive</option></select></div></div><div class="form-actions"><button class="btn ghost" type="button" data-action="close-dialog">Cancel</button><button class="btn" type="submit">Create service</button></div></form>`);
  }
  function categoryDialog() {
    openDialog('Add a category', `<form data-form="create-category"><div class="form-grid"><div class="field full"><label>Category name</label><input name="name" required maxlength="90"></div><div class="field"><label>Display order</label><input type="number" name="display_order" min="1" value="${state.db.gallery_categories.length+1}" required></div><div class="field"><label>Status</label><select name="is_active"><option value="true">Active</option><option value="false">Inactive</option></select></div></div><div class="form-actions"><button class="btn ghost" type="button" data-action="close-dialog">Cancel</button><button class="btn" type="submit">Create category</button></div></form>`);
  }
  function uploadDialog() {
    const cats=categoryRows();
    if(!cats.length) return toast('Add a work category before uploading media.','error');
    openDialog('Upload portfolio media', `<form data-form="upload-gallery"><div class="form-grid"><div class="field full"><label>Photos and videos</label><input type="file" name="media" multiple required accept=".jpg,.jpeg,.png,.webp,.mp4,.mov,image/jpeg,image/png,image/webp,video/mp4,video/quicktime"><span class="field-hint">Supported: JPG, JPEG, PNG, WEBP, MP4 and MOV. Original file quality is preserved.</span></div><div class="field"><label>Category</label><select name="category_id" required>${cats.map(c=>`<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div><div class="field"><label>Publish uploads</label><label class="check-row"><input type="checkbox" name="is_published" checked> Show on public website</label></div><div class="field full"><label>Optional description for all files</label><textarea name="description" placeholder="A short note about these portfolio items…"></textarea></div></div><div class="form-actions"><button class="btn ghost" type="button" data-action="close-dialog">Cancel</button><button class="btn" type="submit">Upload selected media</button></div></form>`);
  }
  function adminReviewDialog() {
    openDialog('Add a review', `<form data-form="admin-create-review"><div class="form-grid"><div class="field full"><label>Customer name</label><input name="name" required></div><div class="field"><label>Rating</label><select name="rating">${[5,4,3,2,1].map(n=>`<option value="${n}">${n} / 5</option>`).join('')}</select></div><div class="field"><label>Status</label><select name="status"><option>Pending</option><option>Approved</option><option>Rejected</option></select></div><div class="field full"><label>Feedback</label><textarea name="feedback" required></textarea></div><div class="field full"><label>Photo (optional)</label><input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></div></div><div class="form-actions"><button class="btn ghost" type="button" data-action="close-dialog">Cancel</button><button class="btn" type="submit">Add review</button></div></form>`);
  }

  function routeContent() {
    if (state.route === '/admin/login' && isAuthed()) { state.route='/admin'; history.replaceState({},'', '/admin'); return dashboardPage(); }
    if (state.route === '/admin/login') return loginPage();
    if (state.route.startsWith('/admin')) return adminPage();
    if (state.route === '/') return publicHeader()+homePage()+footer();
    if (state.route === '/services') return publicHeader()+servicesPage()+footer();
    if (state.route === '/work') return publicHeader()+workPage()+footer();
    if (state.route === '/reviews') return publicHeader()+reviewsPage()+footer();
    if (state.route === '/contact') return publicHeader()+contactPage()+footer();
    return publicHeader()+`<main class="container"><div class="inner-hero"><div class="eyebrow">404</div><h1 class="page-title">This page wandered off.</h1><p class="lead">The page you are looking for is not available.</p><a class="btn" href="/" data-link>Return home</a></div></main>`+footer();
  }
  function render() {
    setTheme();
    const app=$('#app');
    try { app.innerHTML = routeContent(); hydrateBrandLogos(); }
    catch(err) { console.error(err); app.innerHTML = `<main class="container"><div class="empty-state"><h3>Something went wrong</h3><p>${esc(err.message || 'Please try again.')}</p><button class="btn" data-action="retry">Retry</button></div></main>`; }
  }
  function navigate(path, replace = false) {
    if (path.startsWith('/admin') && path !== '/admin/login' && !isAuthed()) path='/admin/login';
    if (path === '/admin/login' && isAuthed()) path='/admin';
    if (replace) history.replaceState({},'',path); else if (location.pathname !== path) history.pushState({},'',path);
    state.route=path; state.mobileNav=false; state.adminSidebar=false; state.searchValue=''; render(); window.scrollTo(0,0);
  }
  function currentPath() { return location.pathname.replace(/\/$/,'') || '/'; }

  function getFormData(form) { return Object.fromEntries(new FormData(form).entries()); }
  function validateImage(file) { return ['image/jpeg','image/png','image/webp'].includes(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name); }
  function validateGallery(file) { return validateImage(file) || ['video/mp4','video/quicktime'].includes(file.type) || /\.(mp4|mov)$/i.test(file.name); }
  async function removeMediaReference(media) { if(media && media.fileKey) await deleteFile(media.fileKey); }

  async function handleSubmit(event) {
    const form=event.target.closest('form[data-form]'); if(!form) return;
    event.preventDefault(); const type=form.dataset.form; const fd=new FormData(form); const val=name=>String(fd.get(name)||'').trim();
    try {
      if(type==='login') {
        await api('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: val('email'), password: fd.get('password') }) });
        state.authenticated = true; state.db = await api('/api/admin/state');
        toast('Welcome to Shamit’s studio admin.'); navigate('/admin');
      }
      if(type==='setup') {
        const credentials={email:val('email'),password:fd.get('password'),setup_token:val('setup_token')};
        await api('/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(credentials)});
        await api('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:credentials.email,password:credentials.password})});
        state.authenticated=true; state.db=await api('/api/admin/state');
        toast('Administrator account created. Welcome to the studio admin.'); navigate('/admin');
      }
      if(type==='public-review') {
        const photo=(form.elements.photo && form.elements.photo.files && form.elements.photo.files[0]); if(photo && !validateImage(photo)) return toast('Please choose a JPG, PNG or WEBP photo.','error');
        if(!val('name')||!val('feedback')) return toast('Please complete your name and feedback.','error');
        await api('/api/public/reviews', { method: 'POST', body: new FormData(form) });
        closeDialog(); toast('Thank you for sharing your experience. Your review will appear after approval.');
        state.db = await api('/api/state'); render();
      }
      if(type==='admin-create-review') {
        const photo=(form.elements.photo && form.elements.photo.files && form.elements.photo.files[0]); if(photo && !validateImage(photo)) return toast('Please choose a JPG, PNG or WEBP photo.','error');
        if(!val('name')||!val('feedback')) return toast('Please complete the customer name and feedback.','error');
        const photoRecord=photo?await fileRecord(photo):null;
        state.db.reviews.push({ id:uid(), name:val('name'), rating:Math.min(5,Math.max(1,Number(val('rating')||5))), feedback:val('feedback'), photo:photoRecord, status:val('status')||'Pending', review_date:nowISO(), created_at:nowISO(), updated_at:nowISO() });
        await persist(); closeDialog(); toast('Review added.'); navigate('/admin/reviews');
      }
      if(type==='create-service') {
        const order=Number(val('display_order')); if(!val('name')||!val('description')||!Number.isFinite(order)||order<1) return toast('Please complete the required service fields.','error');
        const r={id:uid(),name:val('name'),description:val('description'),display_order:order,is_active:val('is_active')==='true',created_at:nowISO(),updated_at:nowISO()}; state.db.services.push(r); await persist(); closeDialog(); toast('Service created.'); navigate('/admin/services');
      }
      if(type==='save-service') {
        const r=state.db.services.find(x=>x.id===form.dataset.id); if(!r) return toast('Service not found.','error');
        Object.assign(r,{name:val('name'),description:val('description'),display_order:Number(val('display_order')),is_active:val('is_active')==='true',updated_at:nowISO()}); await persist(); toast('Service updated.'); render();
      }
      if(type==='create-category') {
        const order=Number(val('display_order')); if(!val('name')||!Number.isFinite(order)||order<1) return toast('Please enter a name and valid order.','error');
        state.db.gallery_categories.push({id:uid(),name:val('name'),display_order:order,is_active:val('is_active')==='true',created_at:nowISO(),updated_at:nowISO()}); await persist(); closeDialog(); toast('Category created.'); navigate('/admin/categories');
      }
      if(type==='save-category') {
        const r=state.db.gallery_categories.find(x=>x.id===form.dataset.id); if(!r) return toast('Category not found.','error');
        const previous=r.name; Object.assign(r,{name:val('name'),display_order:Number(val('display_order')),is_active:val('is_active')==='true',updated_at:nowISO()});
        // Category lookup is by stable id, so existing gallery items retain their relation.
        await persist(); toast('Category updated.'); render();
      }
      if(type==='save-settings') {
        const s=settings(); const profile=form.elements.profile_photo.files[0]; const logo=form.elements.logo.files[0];
        if(profile && !validateImage(profile)) return toast('Profile photo must be JPG, PNG or WEBP.','error');
        if(logo && !validateImage(logo)) return toast('Logo must be JPG, PNG or WEBP.','error');
        const oldProfile=(s.profile_photo && s.profile_photo.fileKey), oldLogo=(s.logo && s.logo.fileKey);
        const profileRec=profile?await fileRecord(profile):s.profile_photo; const logoRec=logo?await fileRecord(logo):s.logo;
        Object.assign(s,{name:val('name'),introduction:val('introduction'),experience:val('experience'),years_experience:val('years_experience')===''?null:Number(val('years_experience')),courses:val('courses'),academy:val('academy'),qualifications:val('qualifications'),email:val('email'),phone:val('phone'),instagram:val('instagram'),whatsapp:val('whatsapp'),profile_photo:form.elements.remove_profile_photo.checked?null:profileRec,logo:form.elements.remove_logo.checked?null:logoRec,updated_at:nowISO()});
        await persist();
        if((profile || form.elements.remove_profile_photo.checked) && oldProfile) await deleteFile(oldProfile); if((logo || form.elements.remove_logo.checked) && oldLogo) await deleteFile(oldLogo);
        toast('Business settings saved.'); render();
      }
      if(type==='upload-gallery') {
        const files=[...form.elements.media.files]; if(!files.length) return toast('Choose at least one file.','error');
        const invalid=files.filter(f=>!validateGallery(f)); if(invalid.length) return toast(`Unsupported file type: ${invalid[0].name}`,'error');
        const category_id=val('category_id'); const is_published=form.elements.is_published.checked; let added=0, duplicates=0;
        for(const file of files) {
          const source_key=`${file.name}::${file.size}`;
          if(state.db.gallery.some(g=>g.source_key===source_key)) { duplicates++; continue; }
          const media=await fileRecord(file); const media_type=validateImage(file)?'Photo':'Video';
          state.db.gallery.push({id:uid(),name:file.name.replace(/\.[^.]+$/,''),description:val('description'),category_id,media,media_type,is_published,display_order:state.db.gallery.length+1,source_key,created_at:nowISO(),updated_at:nowISO()}); added++;
        }
        await persist(); closeDialog(); toast(`${added} file(s) uploaded${duplicates?`; ${duplicates} duplicate(s) skipped`:''}.`); render();
      }
      if(type==='save-gallery') {
        const g=state.db.gallery.find(x=>x.id===form.dataset.id); if(!g) return toast('Portfolio item not found.','error');
        const replacement=form.elements.media.files[0]; if(replacement && !validateGallery(replacement)) return toast('Unsupported file type.','error');
        if(replacement) {
          const source_key=`${replacement.name}::${replacement.size}`;
          if(state.db.gallery.some(x=>x.id!==g.id && x.source_key===source_key)) return toast('This file is already in your portfolio. Duplicate skipped.','error');
          g._previousMedia = g.media; g.media=await fileRecord(replacement); g.media_type=validateImage(replacement)?'Photo':'Video'; g.source_key=source_key;
        }
        const previousMedia = g._previousMedia; delete g._previousMedia;
        Object.assign(g,{name:val('name'),description:val('description'),category_id:val('category_id'),display_order:Number(val('display_order')),is_published:form.elements.is_published.checked,updated_at:nowISO()}); await persist();
        if(replacement && previousMedia) await removeMediaReference(previousMedia);
        toast('Portfolio item saved.'); render();
      }
      if(type==='save-review') {
        const r=state.db.reviews.find(x=>x.id===form.dataset.id); if(!r) return toast('Review not found.','error');
        const photo=form.elements.photo.files[0]; if(photo && !validateImage(photo)) return toast('Photo must be JPG, PNG or WEBP.','error');
        const old=r.photo; if(photo) r.photo=await fileRecord(photo);
        Object.assign(r,{name:val('name'),rating:Number(val('rating')),feedback:val('feedback'),status:val('status'),review_date:val('review_date')?new Date(val('review_date')+'T12:00:00').toISOString():r.review_date,updated_at:nowISO()});
        await persist(); if(photo && (old && old.fileKey)) await deleteFile(old.fileKey); toast('Review updated.'); render();
      }
    } catch(err) { console.error(err); toast(err.message || 'The change could not be saved. Please try again.','error'); }
  }

  async function handleClick(event) {
    const link=event.target.closest('a[data-link]');
    if(link && link.origin===location.origin && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.button===0) { event.preventDefault(); navigate(link.getAttribute('href')); return; }
    const el=event.target.closest('[data-action]'); if(!el) return;
    const action=el.dataset.action;
    if(action==='toggle-theme') { state.theme=state.theme==='dark'?'light':'dark'; setTheme(); render(); }
    if(action==='toggle-mobile-nav') { state.mobileNav=!state.mobileNav; render(); }
    if(action==='toggle-admin-sidebar') { state.adminSidebar=!state.adminSidebar; render(); }
    if(action==='close-admin-sidebar') { state.adminSidebar=false; render(); }
    if(action==='logout') { try { await api('/api/auth/logout', { method: 'POST' }); state.authenticated=false; state.db=await api('/api/state'); toast('You have signed out.'); navigate('/admin/login'); } catch(err) { toast(err.message,'error'); } }
    if(action==='close-dialog') closeDialog();
    if(action==='write-review') reviewDialog();
    if(action==='set-rating') { state.reviewRating=Number(el.dataset.rating); $$('.star-picker button').forEach(b=>b.classList.toggle('selected',Number(b.dataset.rating)<=state.reviewRating)); const input=$('input[name="rating"]', $('#app-dialog')); if(input) input.value=state.reviewRating; }
    if(action==='new-service') serviceDialog();
    if(action==='new-category') categoryDialog();
    if(action==='upload-gallery') uploadDialog();
    if(action==='admin-add-review') adminReviewDialog();
    if(action==='filter-work') { state.workFilter=el.dataset.filter; render(); }
    if(action==='filter-reviews') { state.reviewFilter=el.dataset.filter; state.pagination.reviews=1; render(); }
    if(action==='page-prev' || action==='page-next') { const key=el.dataset.key; state.pagination[key]=Math.max(1,(state.pagination[key]||1)+(action==='page-prev'?-1:1)); render(); }
    if(action==='delete-service') { const r=state.db.services.find(x=>x.id===el.dataset.id); if(r && confirm(`Delete “${r.name}”?`)) { state.db.services=state.db.services.filter(x=>x.id!==r.id); await persist(); toast('Service deleted.'); navigate('/admin/services'); } }
    if(action==='delete-category') { const r=state.db.gallery_categories.find(x=>x.id===el.dataset.id); if(r && confirm(`Delete “${r.name}”? Gallery items in this category will keep their files but become uncategorised.`)) { state.db.gallery_categories=state.db.gallery_categories.filter(x=>x.id!==r.id); await persist(); toast('Category deleted.'); navigate('/admin/categories'); } }
    if(action==='toggle-publish') { const g=state.db.gallery.find(x=>x.id===el.dataset.id); if(g) { const old=g.is_published; g.is_published=!old; await persist(); render(); toast(g.is_published?'Portfolio item published.':'Portfolio item hidden.'); } }
    if(action==='move-gallery') { const sorted=galleryRows(); const idx=sorted.findIndex(g=>g.id===el.dataset.id); const target=idx+(el.dataset.dir==='up'?-1:1); if(idx>=0&&target>=0&&target<sorted.length) { const a=sorted[idx],b=sorted[target]; const order=a.display_order; a.display_order=b.display_order; b.display_order=order; await persist(); render(); } }
    if(action==='delete-gallery') { const g=state.db.gallery.find(x=>x.id===el.dataset.id); if(g && confirm(`Delete “${g.name}” and its uploaded file?`)) { state.db.gallery=state.db.gallery.filter(x=>x.id!==g.id); await persist(); await removeMediaReference(g.media); toast('Portfolio item deleted.'); navigate('/admin/work'); } }
    if(action==='review-status') { const r=state.db.reviews.find(x=>x.id===el.dataset.id); if(r) { r.status=el.dataset.status; r.updated_at=nowISO(); await persist(); toast(`Review ${r.status.toLowerCase()}.`); render(); } }
    if(action==='delete-review') { const r=state.db.reviews.find(x=>x.id===el.dataset.id); if(r && confirm(`Delete review from ${r.name}?`)) { state.db.reviews=state.db.reviews.filter(x=>x.id!==r.id); await persist(); await removeMediaReference(r.photo); toast('Review deleted.'); navigate('/admin/reviews'); } }
    if(action==='retry') render();
    if(action==='open-lightbox') { const all=galleryRows().filter(g=>g.is_published && (state.workFilter==='all'||g.category_id===state.workFilter)); state.lightboxItems=all; state.lightboxIndex=all.findIndex(g=>g.id===el.dataset.id); await showLightbox(); }
    if(action==='lightbox-prev') { state.lightboxIndex=(state.lightboxIndex-1+state.lightboxItems.length)%state.lightboxItems.length; await showLightbox(); }
    if(action==='lightbox-next') { state.lightboxIndex=(state.lightboxIndex+1)%state.lightboxItems.length; await showLightbox(); }
  }
  async function showLightbox() {
    const item=state.lightboxItems[state.lightboxIndex]; if(!item) return;
    const url=await fileURL((item.media && item.media.fileKey));
    const media=item.media_type==='Video'?`<video src="${url}" controls autoplay playsinline></video>`:`<img src="${url}" alt="${esc(item.name)}">`;
    openDialog(esc(item.name||'Portfolio'),`<div class="lightbox-stage"><button class="lightbox-nav prev" data-action="lightbox-prev" aria-label="Previous">‹</button>${media}<button class="lightbox-nav next" data-action="lightbox-next" aria-label="Next">›</button></div><div class="lightbox-caption"><span>${state.lightboxIndex+1} / ${state.lightboxItems.length} · ${esc(categoryName(item.category_id))}</span><p>${esc(item.description||'')}</p></div>`,'lightbox');
  }

  async function handleChange(event) {
    const el=event.target;
    if(el.matches('[data-search]')) { state.searchValue=el.value; const pos=el.selectionStart; render(); const next=$(`[data-search="${CSS.escape(el.dataset.search)}"]`); if(next) { next.focus(); next.setSelectionRange(pos,pos); } }
    if(el.dataset.change==='work-category') { state.workAdminCategory=el.value; render(); }
    if(el.dataset.change==='work-published') { state.workAdminPublished=el.value; render(); }
  }

  function onKeyDown(event) {
    if(event.key==='Escape') { state.mobileNav=false; state.adminSidebar=false; }
    if(($('#app-dialog') && $('#app-dialog').open) && state.lightboxItems.length && $('#app-dialog').classList.contains('lightbox')) {
      if(event.key==='ArrowLeft') { event.preventDefault(); handleClick({target:Object.assign(document.createElement('button'),{dataset:{action:'lightbox-prev'}})}); }
      if(event.key==='ArrowRight') { event.preventDefault(); handleClick({target:Object.assign(document.createElement('button'),{dataset:{action:'lightbox-next'}})}); }
    }
  }

  window.addEventListener('popstate',()=>{state.route=currentPath(); render();});
  document.addEventListener('click', event => { handleClick(event).catch(err => { toast(err.message || 'The action could not be completed.', 'error'); render(); }); });
  document.addEventListener('submit',handleSubmit);
  document.addEventListener('change',handleChange);
  document.addEventListener('input',event=>{ if(event.target.matches('[data-search]')) handleChange(event); });
  document.addEventListener('keydown',onKeyDown);

  window.addEventListener('error', event => {
    console.error('Studio startup error:', event.error || event.message);
    const app=$('#app');
    if (app && app.querySelector('.boot-screen')) app.innerHTML = `<main class="container"><div class="empty-state"><h3>Studio could not start</h3><p>${esc(event.message || 'A JavaScript error occurred while starting the studio.')}</p><button class="btn" onclick="location.reload()">Retry</button></div></main>`;
  });
  state.route=currentPath();
  loadState().then(() => {
    if (state.route.startsWith('/admin') && state.route !== '/admin/login' && !isAuthed()) state.route='/admin/login';
    if (state.route === '/admin/login' && isAuthed()) state.route='/admin';
    history.replaceState({}, '', state.route);
    render();
  }).catch(err => {
    console.error('Studio startup failed:', err);
    const app=$('#app');
    if (app) app.innerHTML = `<main class="container"><div class="empty-state"><h3>Studio could not finish loading</h3><p>${esc(err.message || 'Please restart the app and try again.')}</p><button class="btn" onclick="location.reload()">Retry</button></div></main>`;
  });
})();
