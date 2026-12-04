'use strict';
/** Server-Sent Events helper. */
function openSse(res) {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  let closed = false;
  res.on('close', () => { closed = true; });
  const ping = setInterval(() => { if (!closed) res.write(': ping\n\n'); }, 15000);
  return {
    send(event, data) { if (closed) return; res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
    end() { clearInterval(ping); if (!closed) res.end(); closed = true; },
    get closed() { return closed; },
  };
}
module.exports = { openSse };
