/* API client: same-origin cookies + CSRF header. Secrets never live in the browser. */
let csrf = '';
export function setCsrf(t) { csrf = t; }
export class ApiError extends Error { constructor(msg, status, data) { super(msg); this.status = status; this.data = data; } }

export async function api(method, url, body, { raw = false, signal, headers = {} } = {}) {
  const h = { ...headers };
  if (method !== 'GET' && csrf) h['x-csrf-token'] = csrf;
  let b = body;
  if (body !== undefined && !(body instanceof FormData) && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
  const res = await fetch(url, { method, headers: h, body: b, credentials: 'same-origin', signal });
  if (res.status === 401 && !url.startsWith('/api/auth/')) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.hash); throw new ApiError('Sesi berakhir', 401); }
  if (raw) { if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(d.error || res.statusText, res.status, d); } return res; }
  const d = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(d?.error || `Request gagal (${res.status})`, res.status, d);
  return d;
}
export const get = (u, o) => api('GET', u, undefined, o);
export const post = (u, b, o) => api('POST', u, b ?? {}, o);
export const put = (u, b) => api('PUT', u, b);
export const patch = (u, b) => api('PATCH', u, b);
export const del = (u, b) => api('DELETE', u, b);

/** POST + read Server-Sent Events from the response body (fetch reader; supports abort). */
export async function sse(url, body, onEvent, { signal } = {}) {
  const res = await api('POST', url, body, { raw: true, signal });
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true }); let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const blk = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = (blk.match(/^event: (.*)$/m) || [])[1]; const d = (blk.match(/^data: (.*)$/m) || [])[1];
        if (!ev) continue;
        let data = null; try { data = JSON.parse(d); } catch { data = d; }
        await onEvent(ev, data);
      }
    }
  } catch (e) { if (e.name !== 'AbortError') throw e; }
}

/** Download a binary endpoint as a file (keeps cookies; works for ZIP export). */
export async function download(url, fallbackName = 'download') {
  const res = await api('GET', url, undefined, { raw: true });
  const cd = res.headers.get('content-disposition') || '';
  const name = (cd.match(/filename="([^"]+)"/) || [])[1] || fallbackName;
  const blob = await res.blob();
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return { name, files: res.headers.get('x-files') };
}
