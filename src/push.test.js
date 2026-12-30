import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SUB = { endpoint: 'https://push.example/abc', toJSON: () => ({ endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } }) };

function setup({ sub = SUB, token = 'tok' } = {}) {
  const store = new Map(token ? [['auth', JSON.stringify({ token, user: { email: 'a@b.c' } })]] : []);
  const unsubscribe = vi.fn(async () => true);
  const state = { sub: sub && { ...sub, unsubscribe } };
  const reg = { pushManager: { getSubscription: vi.fn(async () => state.sub) } };
  const calls = [];
  vi.stubGlobal('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) });
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), PushManager: {}, Notification: { permission: 'granted' } });
  vi.stubGlobal('Event', class {});
  vi.stubGlobal('Notification', { permission: 'granted' });
  const sw = { getRegistration: vi.fn(async () => reg), ready: Promise.resolve(reg) };
  vi.stubGlobal('navigator', { serviceWorker: sw });
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url: String(url), method: init.method, auth: init.headers.Authorization, body: init.body && JSON.parse(init.body), tokenAtCall: JSON.parse(store.get('auth') || 'null')?.token });
    return { status: 200, ok: true, json: async () => ({ ok: true }) };
  }));
  return { sw, store, calls, unsubscribe, reg, state };
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe('sign-out', () => {
  it('removes the server row with the valid token, keeps the browser subscription, then clears auth', async () => {
    const t = setup();
    const { signOut } = await import('./lib.js');
    await signOut();
    const del = t.calls.find((c) => c.method === 'DELETE');
    expect(del.url).toMatch(/\/push$/);
    expect(del.auth).toBe('Bearer tok');
    expect(del.body).toEqual({ endpoint: 'https://push.example/abc' });
    expect(t.unsubscribe).not.toHaveBeenCalled();
    expect(t.store.has('auth')).toBe(false);
  });

  it('keeps the user signed in and reports the error when the server cannot be reached', async () => {
    const t = setup();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const { signOut } = await import('./lib.js');
    await expect(signOut()).rejects.toThrow('offline');
    expect(t.store.has('auth')).toBe(true);
    expect(t.unsubscribe).not.toHaveBeenCalled();
  });

  it('keeps the user signed in when the server rejects the removal', async () => {
    const t = setup();
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 500, ok: false, json: async () => ({}) })));
    const { signOut } = await import('./lib.js');
    await expect(signOut()).rejects.toThrow('HTTP 500');
    expect(t.store.has('auth')).toBe(true);
  });

  it('signs out without a request when there is no subscription', async () => {
    const t = setup({ sub: null });
    const { signOut } = await import('./lib.js');
    await signOut();
    expect(t.calls).toEqual([]);
    expect(t.store.has('auth')).toBe(false);
  });
});

describe('sign-in', () => {
  it('registers an existing browser subscription without changing it', async () => {
    const t = setup();
    const { registerExistingPush } = await import('./lib.js');
    await registerExistingPush();
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({ method: 'POST', auth: 'Bearer tok', body: { subscription: SUB.toJSON() } });
    expect(t.unsubscribe).not.toHaveBeenCalled();
  });

  it('does nothing without a subscription or without a token', async () => {
    const a = setup({ sub: null });
    const { registerExistingPush } = await import('./lib.js');
    await registerExistingPush();
    expect(a.calls).toEqual([]);
    vi.resetModules();
    const b = setup({ token: null });
    const m = await import('./lib.js');
    await m.registerExistingPush();
    expect(b.calls).toEqual([]);
  });
});

describe('switch state', () => {
  it('reads the subscription from the ready registration when none exists yet at call time', async () => {
    const t = setup();
    t.sw.getRegistration = vi.fn(async () => undefined);
    const { pushState } = await import('./lib.js');
    expect(await pushState()).toBe('on');
    expect(t.reg.pushManager.getSubscription).toHaveBeenCalled();
  });

  it('reads off when the browser holds no subscription', async () => {
    setup({ sub: null });
    const { pushState } = await import('./lib.js');
    expect(await pushState()).toBe('off');
  });
});

describe('ending a trip and taking it back', () => {
  const ok = { status: 200, ok: true, json: async () => ({ ok: true }) };
  async function slowWorker() {
    const t = setup();
    const requests = [];
    vi.stubGlobal('fetch', vi.fn((url, init) => new Promise((resolve, reject) => {
      requests.push({ method: init.method, line: init.body && JSON.parse(init.body).trip.line, done: () => resolve(ok), fail: () => reject(new Error('offline')) });
      init.signal?.addEventListener('abort', () => reject(init.signal.reason));
    })));
    const { syncTrip } = await import('./lib.js');
    const sent = () => requests.map((r) => r.method);
    return { ...t, requests, sent, syncTrip };
  }
  const settle = () => new Promise((r) => setTimeout(r));
  const trip = { line: '132' };

  it('sends one end when no other request is open', async () => {
    const t = await slowWorker();
    t.syncTrip(null);
    t.requests[0].done();
    await settle();
    expect(t.sent()).toEqual(['DELETE']);
  });

  it('ends at once while the trip is still being sent, and once more after that', async () => {
    const t = await slowWorker();
    t.syncTrip(trip);
    await settle();
    t.syncTrip(null);
    expect(t.sent()).toEqual(['PUT', 'DELETE']);
    t.requests[1].done();
    await settle();
    expect(t.sent()).toEqual(['PUT', 'DELETE']);
    t.requests[0].done();
    await settle();
    expect(t.sent()).toEqual(['PUT', 'DELETE', 'DELETE']);
  });

  it('sends the trip again only after the end has arrived', async () => {
    const t = await slowWorker();
    t.syncTrip(null);
    t.syncTrip(trip);
    await settle();
    expect(t.sent()).toEqual(['DELETE']);
    t.requests[0].done();
    await settle();
    expect(t.sent()).toEqual(['DELETE', 'PUT']);
  });

  it('sends the trip again when the end could not be delivered', async () => {
    const t = await slowWorker();
    t.syncTrip(null);
    t.syncTrip(trip);
    await settle();
    t.requests[0].fail();
    await settle();
    expect(t.sent()).toEqual(['DELETE', 'PUT']);
  });

  it('does not send a waiting trip that has been ended again', async () => {
    const t = await slowWorker();
    t.syncTrip(null);
    t.syncTrip(trip);
    t.syncTrip(null);
    expect(t.sent()).toEqual(['DELETE', 'DELETE']);
    t.requests[1].done();
    t.requests[0].done();
    await settle();
    expect(t.sent()).toEqual(['DELETE', 'DELETE', 'DELETE']);
  });

  it('sends the trip once after end, undo, end, undo while the first end is stalled', async () => {
    const t = await slowWorker();
    t.syncTrip(null);
    t.syncTrip(trip);
    t.syncTrip(null);
    t.requests[1].done();
    await settle();
    t.syncTrip(trip);
    await settle();
    expect(t.sent()).toEqual(['DELETE', 'DELETE']);
    t.requests[0].fail();
    await settle();
    expect(t.sent()).toEqual(['DELETE', 'DELETE', 'PUT']);
  });

  it('sends only the last of three edits made while the end is open', async () => {
    const t = await slowWorker();
    t.syncTrip(null);
    for (const line of ['1', '7', '9']) t.syncTrip({ line });
    t.requests[0].done();
    await settle();
    expect(t.requests.map((r) => r.line).slice(1)).toEqual(['9']);
  });

  it('gives up a stalled request after 10 seconds and sends the next one', async () => {
    const gaveUp = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(gaveUp.signal);
    const t = await slowWorker();
    t.syncTrip(null);
    t.syncTrip(trip);
    await settle();
    expect(timeout).toHaveBeenCalledWith(10000);
    expect(t.sent()).toEqual(['DELETE']);
    gaveUp.abort();
    await settle();
    expect(t.sent()).toEqual(['DELETE', 'PUT']);
    timeout.mockRestore();
  });
});
