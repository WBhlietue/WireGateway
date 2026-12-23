const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--fg:#1b1f24;--mut:#667085;--line:#e4e7ec;--acc:#2563eb;--ok:#16a34a;--bad:#dc2626;--warn:#d97706}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--fg:#e6e8eb;--mut:#98a2b3;--line:#2a2f3a;--acc:#60a5fa}}
*{box-sizing:border-box}body{margin:0;font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg)}
header{display:flex;align-items:center;gap:16px;padding:12px 24px;border-bottom:1px solid var(--line);background:var(--card)}
header b{font-size:16px}header nav{display:flex;gap:12px;flex:1}header a{color:var(--fg);text-decoration:none}header a:hover{color:var(--acc)}
main{max-width:1200px;margin:0 auto;padding:24px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:16px}
h1{font-size:20px;margin:0 0 12px}h2{font-size:16px;margin:0 0 12px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--mut);font-weight:500;font-size:12px;text-transform:uppercase}
tr.click{cursor:pointer}tr.click:hover{background:color-mix(in srgb,var(--acc) 8%,transparent)}
input,select,button{font:inherit;padding:7px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg)}
input{min-width:0}button{cursor:pointer;background:var(--acc);color:#fff;border-color:var(--acc)}button.sec{background:transparent;color:var(--fg);border-color:var(--line)}
button.danger{background:transparent;color:var(--bad);border-color:var(--bad)}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.mut{color:var(--mut)}code,.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12.5px}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid var(--line)}
.s-succeeded,.s-delivered{color:var(--ok);border-color:var(--ok)}.s-failed,.s-canceled{color:var(--bad);border-color:var(--bad)}.s-pending{color:var(--warn);border-color:var(--warn)}.s-refunded{color:var(--mut)}
.secret{background:color-mix(in srgb,var(--warn) 12%,transparent);border:1px solid var(--warn);padding:10px;border-radius:8px;word-break:break-all}
.grid{display:grid;grid-template-columns:160px 1fr;gap:6px 12px}.err{color:var(--bad)}
dialog{border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--fg);max-width:900px;width:92vw}dialog::backdrop{background:#0006}
.docs{max-width:900px}.docs pre{background:color-mix(in srgb,var(--fg) 6%,transparent);padding:12px;border-radius:8px;overflow:auto}.docs code{font-size:13px}
.docs table{margin:8px 0}.docs h1{font-size:24px}.docs h2{font-size:19px;margin-top:28px;border-top:1px solid var(--line);padding-top:18px}.docs h3{font-size:15px;margin-top:20px}
`;

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

function shell(title: string, body: string, nav = true) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · WireGateway</title><meta name="robots" content="noindex"><style>${STYLE}</style></head><body>
<header><b>WireGateway</b><nav>${nav ? `<a href="/admin">Projects</a><a href="/admin#payments">Payments</a><a href="/docs">API docs</a>` : `<a href="/docs">API docs</a>`}</nav>
${nav ? `<form method="post" action="/admin/logout"><button class="sec">Log out</button></form>` : ""}</header>
<main>${body}</main></body></html>`;
}

export function loginPage(error: boolean, configured: boolean) {
  return shell(
    "Login",
    `<div class="card" style="max-width:380px;margin:60px auto"><h1>Admin login</h1>
${configured ? "" : `<p class="err">ADMIN_PASSWORD secret is not set.</p>`}
${error ? `<p class="err">Wrong password.</p>` : ""}
<form method="post" action="/admin/login" class="row"><input type="password" name="password" placeholder="Password" autofocus required style="flex:1"><button>Log in</button></form></div>`,
    false,
  );
}

export function docsPage(html: string, admin: boolean) {
  return shell("API docs", `<div class="card docs">${html}</div>`, admin);
}

export function panelPage() {
  return shell("Admin", `<div id="app"><p class="mut">Loading…</p></div>
<dialog id="dlg"><div id="dlgBody"></div><div class="row" style="justify-content:flex-end;margin-top:12px"><button class="sec" onclick="dlg.close()">Close</button></div></dialog>
<script>${PANEL_JS}</script>`);
}

const PANEL_JS = String.raw`
const $ = (s) => document.querySelector(s);
const app = $('#app'), dlg = $('#dlg'), dlgBody = $('#dlgBody');
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const ts = (t) => t ? new Date(t * 1000).toLocaleString() : '—';
const money = (n) => (n ?? 0).toLocaleString() + ' ₮';
const pill = (s) => '<span class="pill s-' + h(s) + '">' + h(s) + '</span>';
async function api(method, path, body) {
  const r = await fetch('/admin/api' + path, { method, headers: body !== undefined ? {'Content-Type':'application/json'} : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (r.status === 401) { location.href = '/admin'; throw new Error('unauthorized'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || ('HTTP ' + r.status));
  return j;
}
function show(html) { dlgBody.innerHTML = html; dlg.showModal(); }
function secretBox(label, value) { return '<p><b>' + h(label) + '</b></p><div class="secret mono">' + h(value) + '</div><p class="mut">Copy it now. ' + (label.includes('API key') ? 'It is stored hashed and cannot be shown again.' : '') + '</p>'; }

async function route() {
  const hash = location.hash.slice(1);
  try {
    if (hash.startsWith('project/')) return await projectView(hash.slice(8));
    if (hash === 'payments') return await paymentsView();
    return await projectsView();
  } catch (e) { app.innerHTML = '<p class="err">' + h(e.message) + '</p>'; }
}
window.addEventListener('hashchange', route);

async function projectsView() {
  const [{ data }, st] = await Promise.all([api('GET', '/projects'), api('GET', '/status').catch(() => null)]);
  app.innerHTML =
    (st ? '<div class="card"><h2>wire.mn connection</h2><div class="grid">' +
      '<span class="mut">API key</span><span>' + (st.wire_api_key_set ? pill('succeeded').replace('succeeded','set') : pill('failed').replace('failed','missing')) + '</span>' +
      '<span class="mut">Webhook secret</span><span>' + (st.wire_webhook_secret_set ? pill('succeeded').replace('succeeded','set') : pill('failed').replace('failed','missing')) + '</span>' +
      '<span class="mut">Webhook URL</span><span class="mono">' + h(st.wire_webhook_url) + '</span>' +
      '<span class="mut">wire.mn endpoints</span><span class="mono">' + (st.wire_error ? '<span class="err">' + h(st.wire_error) + '</span>' : h(JSON.stringify((st.wire_webhook_endpoints||[]).map(e => ({url:e.url,status:e.status}))))) + '</span>' +
      '</div></div>' : '') +
    '<div class="card"><h1>Projects</h1><table><thead><tr><th>Slug</th><th>Name</th><th>Webhook URL</th><th>API key</th><th>Payments</th><th>Paid</th><th>Status</th></tr></thead><tbody>' +
    (data.map(p => '<tr class="click" onclick="location.hash=\'project/' + p.id + '\'"><td><b>' + h(p.slug) + '</b></td><td>' + h(p.name) + '</td><td class="mono">' + h(p.webhook_url || '—') + '</td><td class="mono">' + h(p.api_key_prefix) + '…</td><td>' + p.payments + '</td><td>' + money(p.paid_total) + '</td><td>' + (p.active ? 'active' : 'disabled') + '</td></tr>').join('') || '<tr><td colspan="7" class="mut">No projects yet.</td></tr>') +
    '</tbody></table></div>' +
    '<div class="card"><h2>New project</h2><form id="np" class="row"><input name="slug" placeholder="slug (e.g. shop)" required pattern="[a-z0-9][a-z0-9-]{1,39}"><input name="name" placeholder="Display name"><input name="webhook_url" placeholder="https://project.example/webhooks/payment" style="flex:1"><button>Create</button></form><p id="npErr" class="err"></p></div>';
  $('#np').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    try {
      const r = await api('POST', '/projects', { slug: f.get('slug'), name: f.get('name') || undefined, webhook_url: f.get('webhook_url') || null });
      show('<h2>Project ' + h(r.project.slug) + ' created</h2>' + secretBox('API key', r.api_key) + secretBox('Webhook secret', r.webhook_secret));
      dlg.addEventListener('close', () => { location.hash = 'project/' + r.project.id; route(); }, { once: true });
    } catch (e) { $('#npErr').textContent = e.message; }
  };
}

function paymentsTable(rows, withProject) {
  return '<table><thead><tr><th>Created</th>' + (withProject ? '<th>Project</th>' : '') + '<th>Payment</th><th>Order</th><th>Amount</th><th>Status</th><th>Paid at</th></tr></thead><tbody>' +
    (rows.map(p => '<tr class="click" onclick="paymentDetail(\'' + p.id + '\')"><td>' + ts(p.created_at) + '</td>' + (withProject ? '<td>' + h(p.project) + '</td>' : '') + '<td class="mono">' + h(p.id) + '<div class="mut">' + h(p.description || '') + '</div></td><td class="mono">' + h(p.order_id || '—') + '</td><td>' + money(p.amount) + '</td><td>' + pill(p.status) + '</td><td>' + ts(p.paid_at) + '</td></tr>').join('') || '<tr><td colspan="7" class="mut">No payments.</td></tr>') +
    '</tbody></table>';
}

async function paymentsView(offset = 0) {
  const params = new URLSearchParams(location.search);
  const status = params.get('status') || '', q = params.get('q') || '';
  const r = await api('GET', '/payments?limit=50&offset=' + offset + (status ? '&status=' + encodeURIComponent(status) : '') + (q ? '&q=' + encodeURIComponent(q) : ''));
  app.innerHTML = '<div class="card"><h1>All payments</h1><form class="row" style="margin-bottom:12px" onsubmit="event.preventDefault();const f=new FormData(this);history.replaceState(null,\'\',\'?status=\'+f.get(\'status\')+\'&q=\'+encodeURIComponent(f.get(\'q\'))+\'#payments\');route()"><select name="status"><option value="">any status</option>' +
    ['pending','succeeded','failed','canceled','refunded'].map(s => '<option' + (s === status ? ' selected' : '') + '>' + s + '</option>').join('') +
    '</select><input name="q" placeholder="payment id / order id / pi_ id" value="' + h(q) + '" style="flex:1"><button>Filter</button></form>' + paymentsTable(r.data, true) +
    '<div class="row" style="margin-top:12px">' + (offset ? '<button class="sec" onclick="paymentsView(' + Math.max(0, offset - 50) + ')">Newer</button>' : '') + (r.has_more ? '<button class="sec" onclick="paymentsView(' + (offset + 50) + ')">Older</button>' : '') + '</div></div>';
}

async function projectView(id) {
  const [{ data }, pays] = await Promise.all([api('GET', '/projects'), api('GET', '/payments?limit=100&project_id=' + encodeURIComponent(id))]);
  const p = data.find(x => x.id === id);
  if (!p) { app.innerHTML = '<p class="err">Project not found</p>'; return; }
  app.innerHTML = '<p><a href="#">← Projects</a></p><div class="card"><h1>' + h(p.name) + ' <span class="mut mono">' + h(p.slug) + '</span></h1><div class="grid">' +
    '<span class="mut">Project id</span><span class="mono">' + h(p.id) + '</span>' +
    '<span class="mut">API key</span><span class="row"><span class="mono">' + h(p.api_key_prefix) + '…</span><button class="sec" id="rk">Rotate API key</button></span>' +
    '<span class="mut">Webhook secret</span><span class="row"><button class="sec" id="rv">Reveal</button><button class="sec" id="rs">Rotate secret</button></span>' +
    '<span class="mut">Webhook URL</span><form id="wu" class="row"><input name="url" value="' + h(p.webhook_url || '') + '" placeholder="https://…" style="min-width:380px"><button>Save</button><button type="button" class="sec" id="tw">Send test ping</button></form>' +
    '<span class="mut">Status</span><span class="row">' + (p.active ? 'active' : 'disabled') + ' <button class="' + (p.active ? 'danger' : 'sec') + '" id="tg">' + (p.active ? 'Disable' : 'Enable') + '</button></span>' +
    '<span class="mut">Totals</span><span>' + p.payments + ' payments, ' + money(p.paid_total) + ' paid</span>' +
    '</div><p id="pErr" class="err"></p></div><div class="card"><h2>Payments (latest 100)</h2>' + paymentsTable(pays.data, false) + '</div>';
  const err = (e) => $('#pErr').textContent = e.message;
  $('#rk').onclick = async () => { if (!confirm('Rotate the API key? The old key stops working immediately.')) return; try { const r = await api('POST', '/projects/' + id + '/rotate-key', {}); show(secretBox('New API key', r.api_key)); dlg.addEventListener('close', route, { once: true }); } catch (e) { err(e); } };
  $('#rs').onclick = async () => { if (!confirm('Rotate the webhook secret? Webhooks are signed with the new secret immediately.')) return; try { const r = await api('POST', '/projects/' + id + '/rotate-secret', {}); show(secretBox('New webhook secret', r.webhook_secret)); } catch (e) { err(e); } };
  $('#rv').onclick = async () => { try { const r = await api('GET', '/projects/' + id + '/secret'); show(secretBox('Webhook secret', r.webhook_secret)); } catch (e) { err(e); } };
  $('#wu').onsubmit = async (ev) => { ev.preventDefault(); try { await api('PATCH', '/projects/' + id, { webhook_url: new FormData(ev.target).get('url') || null }); route(); } catch (e) { err(e); } };
  $('#tw').onclick = async () => { try { const r = await api('POST', '/projects/' + id + '/test-webhook', {}); show('<h2>Test ping</h2><p>' + (r.ok ? pill('delivered') : pill('failed')) + ' HTTP ' + h(r.status ?? '—') + '</p>' + (r.error ? '<pre class="mono">' + h(r.error) + '</pre>' : '')); } catch (e) { err(e); } };
  $('#tg').onclick = async () => { try { await api('PATCH', '/projects/' + id, { active: !p.active }); route(); } catch (e) { err(e); } };
}

async function paymentDetail(id) {
  const r = await api('GET', '/payments/' + id);
  const p = r.payment;
  show('<h2>Payment <span class="mono">' + h(p.id) + '</span></h2><div class="grid">' +
    [['Project', h(p.project)], ['Status', pill(p.status) + ' <span class="mut">wire: ' + h(p.wire_status || '—') + '</span>'], ['Amount', money(p.amount)], ['Refunded', money(p.amount_refunded)],
     ['Order id', h(p.order_id || '—')], ['Description', h(p.description || '—')], ['Checkout URL', p.checkout_url ? '<a class="mono" target="_blank" rel="noopener" href="' + h(p.checkout_url) + '">' + h(p.checkout_url) + '</a>' : '—'],
     ['wire.mn intent', '<span class="mono">' + h(p.wire_payment_intent_id || '—') + '</span>'], ['wire.mn charge', '<span class="mono">' + h(p.wire_charge_id || '—') + '</span>'],
     ['Callback override', '<span class="mono">' + h(p.callback_url || '—') + '</span>'], ['Return URL', '<span class="mono">' + h(p.return_url || '—') + '</span>'],
     ['Metadata', '<span class="mono">' + h(JSON.stringify(p.metadata)) + '</span>'], ['Created', ts(p.created_at)], ['Updated', ts(p.updated_at)], ['Paid', ts(p.paid_at)], ['Expires', ts(p.expires_at)]]
      .map(([k, v]) => '<span class="mut">' + k + '</span><span>' + v + '</span>').join('') +
    '</div><div class="row" style="margin:12px 0"><button class="sec" onclick="syncPay(\'' + p.id + '\')">Re-check with wire.mn</button></div>' +
    '<h2>Webhook deliveries</h2><table><thead><tr><th>Event</th><th>Status</th><th>Attempts</th><th>Last HTTP</th><th>Next try</th><th></th></tr></thead><tbody>' +
    (r.deliveries.map(d => '<tr><td class="mono">' + h(d.event_type) + '<div class="mut">' + h(d.url) + '</div></td><td>' + pill(d.status) + (d.last_error ? '<div class="err mono">' + h(d.last_error) + '</div>' : '') + '</td><td>' + d.attempts + '</td><td>' + h(d.last_status ?? '—') + '</td><td>' + ts(d.next_attempt_at) + '</td><td><button class="sec" onclick="retryDel(\'' + d.id + '\',\'' + p.id + '\')">Resend</button></td></tr>').join('') || '<tr><td colspan="6" class="mut">No deliveries (status unchanged, or no webhook URL).</td></tr>') +
    '</tbody></table>');
}
async function syncPay(id) { try { await api('POST', '/payments/' + id + '/sync', {}); } catch (e) { alert(e.message); } dlg.close(); await paymentDetail(id); route(); }
async function retryDel(id, pid) { try { await api('POST', '/deliveries/' + id + '/retry', {}); } catch (e) { alert(e.message); } dlg.close(); await paymentDetail(pid); }
route();
`;
