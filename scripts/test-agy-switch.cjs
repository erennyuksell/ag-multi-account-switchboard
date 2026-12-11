#!/usr/bin/env node
// Runs the agy account switch (AccountSwitchService.switchAgy) and the hub
// keeper (AgyHubKeeper) against a fake hub process and a fake credential
// store, without Antigravity. The Windows/Linux path (snapshot, verify,
// rollback, report) is forced on macOS through agyState.devForceVerify.
//
//   npm run compile:extension && node --test scripts/test-agy-switch.cjs
//
// What it cannot show: how the real agy reads Windows Credential Manager.

const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

// ── vscode stub: every property is a no-op; dialogs resolve to undefined ──
const noop = new Proxy(function () {}, {
    get: (_t, p) => (p === 'then' ? undefined : noop),
    apply: () => undefined,
    construct: () => noop,
});
const executed = [];
const shown = [];
// What the fake IDE does on workbench.action.restartExtensionHost, set per scenario.
let onHostRestart = null;
const vscodeStub = new Proxy({}, {
    get: (_t, p) => {
        if (p === 'window') return new Proxy({}, { get: (_w, q) => (String(q).startsWith('show') ? async (m) => { shown.push(m); } : noop) });
        if (p === 'commands') return {
            executeCommand: async (c) => { executed.push(c); if (c === 'workbench.action.restartExtensionHost') onHostRestart?.(); },
            registerCommand: noop,
        };
        if (p === 'extensions') return { getExtension: () => undefined };
        if (p === 'env') return { sessionId: 'test-window', appRoot: '' };
        return noop;
    },
});
const realLoad = Module._load;
Module._load = function (request, ...rest) {
    return request === 'vscode' ? vscodeStub : realLoad.call(this, request, ...rest);
};

// AGY_SWITCH_OUT: another build's out/ directory, to run the same scenarios against it.
const OUT_ROOT = process.env.AGY_SWITCH_OUT || path.join(__dirname, '..', 'out');
const OUT = path.join(OUT_ROOT, 'services');
const agyAuth = require(path.join(OUT, 'agyAuth.js'));
const agyHub = require(path.join(OUT, 'agyHub.js'));
const lsClient = require(path.join(OUT_ROOT, 'utils', 'lsClient.js'));
const { AccountSwitchService } = require(path.join(OUT, 'accountSwitch.js'));

const OLD = 'old@example.com';
const NEW = 'new@example.com';
const THIRD = 'third@example.com';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-test-'));
const storeFile = path.join(dir, 'store.json');
const eventsFile = path.join(dir, 'events.jsonl');
const HUB_SCRIPT = path.join(__dirname, 'sim', 'fake-agy-hub.cjs');

// ── fake credential store: one JSON file stands for Credential Manager and the token file ──
let keeper = null;
const storeJson = (email) => JSON.stringify({ email, token: { access_token: 'a', refresh_token: 'r' }, id_token_email: email });
const readEmail = () => { try { return JSON.parse(fs.readFileSync(storeFile, 'utf8')).email; } catch { return ''; } };
const writeStore = (raw) => { fs.writeFileSync(storeFile, raw); keeper?.schedule('token file changed'); };
agyAuth.readAgyKeychainIdentity = async () => readEmail();
agyAuth.readAgyIdentity = () => readEmail();
agyAuth.snapshotAgyStore = async () => { const raw = fs.readFileSync(storeFile, 'utf8'); return { keyring: raw, file: raw }; };
agyAuth.writeAgyToken = async ({ email }) => writeStore(storeJson(email));
agyAuth.restoreAgyStore = async (snap) => writeStore(snap.keyring);
// Hub discovery, set per scenario: (call number, own hub pid) → [{ pid, email }].
// By default none, so the switch must rely on this window's hub.
let discover = () => [];
let discoverCalls = 0;
let ownPidNow = null;
lsClient.findLSEndpoints = async () => discover(discoverCalls++, ownPidNow).map(h => ({ port: 1, csrf: 'x', pid: h.pid, email: h.email }));
// GetUserStatus as protobuf: field 1 (user status) holding field 7 (email).
const field = (n, b) => Buffer.concat([Buffer.from([(n << 3) | 2, b.length]), b]);
lsClient.callLSEndpoint = async (ep) => field(1, field(7, Buffer.from(ep.email)));
lsClient.invalidateLsEndpointCache = () => {};
// Other windows' hubs in the process list, set per scenario; the real list
// would count any Antigravity open on this machine.
let otherHubs = 0;
agyHub.otherWindowHubCount = async () => otherHubs;
lsClient.loadLSCert = () => undefined;

// ── fake IDE: starts the hub as a child of this process, respawns it on exit 42 ──
let hub = null;
let nextPort = 46000 + Math.floor(Math.random() * 1000);
function startHub(mode, respawnMs) {
    const port = nextPort++;
    const csrf = `csrf${port}`;
    const name = `${dir}/agy --hub --hub-port=${port} --csrf_token=${csrf}`;
    const child = spawn('bash', ['-c', `exec -a "${name}" "${process.execPath}" "${HUB_SCRIPT}" ${port} ${csrf} "${storeFile}" "${eventsFile}" ${mode} ${OLD}`], { stdio: 'ignore' });
    hub = { child, mode, respawnMs, stopped: false };
    const me = hub;
    child.on('exit', (code) => {
        if (code === 42 && !me.stopped) setTimeout(() => { if (!me.stopped) startHub(mode, respawnMs); }, respawnMs);
    });
}
function stopHub() {
    if (!hub) return;
    hub.stopped = true;
    try { hub.child.kill(); } catch { /* gone */ }
    hub = null;
}
const events = () => fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitForHub() {
    for (let i = 0; i < 40; i++) {
        const h = await agyHub.findOwnHub();
        if (h && await agyHub.hubIdentity(h).catch(() => '')) return h;
        await sleep(100);
    }
    throw new Error('fake hub did not start');
}

// SecretStorage of the fake IDE; survives a fake extension host restart.
const secrets = new Map();
const secretStorage = {
    get: async (k) => secrets.get(k),
    store: async (k, v) => { secrets.set(k, v); },
    delete: async (k) => { secrets.delete(k); },
};

const memento = (m) => ({ get: (k, d) => m.has(k) ? m.get(k) : d, update: async (k, v) => { v === undefined ? m.delete(k) : m.set(k, v); } });
const globals = new Map();
const globalState = memento(globals);
// workspaceState of the window under test, and of a second window.
const thisWindow = new Map();
const otherWindow = new Map();
// Store lock in the temp folder, not ~/.gemini.
if (agyAuth.AGY_STORE_LOCK) agyAuth.AGY_STORE_LOCK.dir = path.join(dir, 'store.lock');

function service(windowState = thisWindow) {
    const s = Object.create(AccountSwitchService.prototype);
    s.context = { secrets: secretStorage, globalState, workspaceState: memento(windowState) };
    s.switchGeneration = 0;
    s.scheduleTokenRenewal = () => {};
    s.pushUserStatusToUSS = async () => {};
    return s;
}
const uss = { OAuthPreferences: { setOAuthTokenInfo: async () => {} } };
const opts = { email: NEW, name: 'New', accessToken: 'a', refreshToken: 'r', expiryTimestamp: Math.floor(Date.now() / 1000) + 3600 };

const freshState = (verify) => Object.assign(agyHub.agyState, {
    switching: false, hostRestartPending: false, lastHubAction: '', lastReport: '', devForceVerify: verify, devFailSwitch: false,
});

/**
 * One switch from OLD to NEW.
 *   verify        run the Windows/Linux path (default true)
 *   discovery     (call, ownPid) → hubs discovery reports, for other windows
 *   budgetSpent   the keeper has used its Restart RPCs, so it restarts the extension host
 *   tweak(s)      adjust the service before the switch, e.g. to race it
 */
async function scenario(mode, { respawnMs = 1_000, maxWaitMs = 60_000, noHub = false, verify = true,
    discovery = () => [], budgetSpent = false, tweak = null, otherWindowHubs = 0 } = {}) {
    fs.writeFileSync(storeFile, storeJson(OLD));
    fs.writeFileSync(eventsFile, '');
    freshState(verify);
    secrets.clear(); globals.clear(); thisWindow.clear(); otherWindow.clear(); shown.length = 0; executed.length = 0;
    discover = discovery; discoverCalls = 0; ownPidNow = null; otherHubs = otherWindowHubs;
    AccountSwitchService.AGY_MAX_WAIT_MS = maxWaitMs;
    AccountSwitchService.AGY_HUB_APPEAR_MS = 1_000;
    keeper = new agyHub.AgyHubKeeper(() => {});
    if (budgetSpent) keeper.rpcRestarts.push(Date.now(), Date.now());
    let pidBefore = null;
    if (!noHub) { startHub(mode, respawnMs); pidBefore = ownPidNow = (await waitForHub()).pid; }

    // The fake IDE's extension host restart: the hub stops with it, a new
    // host starts a new hub and a fresh extension (fresh module state,
    // fresh keeper) that resumes the switch.
    let resumed = null;
    onHostRestart = () => {
        resumed = (async () => {
            keeper?.dispose();
            stopHub();
            freshState(verify);
            startHub(mode, respawnMs);
            ownPidNow = (await waitForHub()).pid;
            keeper = new agyHub.AgyHubKeeper(() => {});
            // Another window activating meanwhile must not take this window's record.
            await service(otherWindow).resumeAgySwitch();
            await service().resumeAgySwitch();
        })();
    };

    const t0 = Date.now();
    try {
        const s = service();
        tweak?.(s);
        let result, error = null;
        try { result = await s.switchAgy(opts, 0, uss); } catch (e) { error = e; }
        // The keeper restarts the host once the switch lets go of it.
        for (let i = 0; i < 20 && budgetSpent && !resumed; i++) await sleep(100);
        if (resumed) await resumed;
        const own = await agyHub.findOwnHub();
        return {
            result, error, ms: Date.now() - t0, store: readEmail(),
            hubEmail: own ? await agyHub.hubIdentity(own).catch(() => '') : '',
            pidChanged: own ? own.pid !== pidBefore : null,
            restarts: events().filter(e => e.name === 'Restart').length,
            hostRestarts: executed.filter(c => c === 'workbench.action.restartExtensionHost').length,
            report: agyHub.agyState.lastReport,
            shown: [...shown],
            pending: secrets.size,
        };
    } finally {
        onHostRestart = null;
        keeper?.dispose(); keeper = null;
        stopHub();
        await sleep(300);
    }
}

test.after(() => { stopHub(); fs.rmSync(dir, { recursive: true, force: true }); });

test('hub reloads in place on GetAuthStatus: confirmed, no restart', async () => {
    const r = await scenario('reload');
    assert.strictEqual(r.result.confirmed, true, JSON.stringify(r));
    assert.strictEqual(r.store, NEW);
    assert.strictEqual(r.hubEmail, NEW);
    assert.strictEqual(r.pidChanged, false);
    assert.strictEqual(r.restarts, 0);
});

test('reload taking 7 s is waited for, not cut at 3 s: no restart', async () => {
    const r = await scenario('reload7');
    assert.strictEqual(r.result.confirmed, true, JSON.stringify(r));
    assert.strictEqual(r.restarts, 0, JSON.stringify(r));
});

test('hub takes the account only on restart, IDE respawns it after 15 s: one Restart, confirmed', async () => {
    const r = await scenario('restartOnly', { respawnMs: 15_000 });
    assert.strictEqual(r.result.confirmed, true, JSON.stringify(r));
    assert.strictEqual(r.store, NEW);
    assert.strictEqual(r.hubEmail, NEW);
    assert.strictEqual(r.pidChanged, true);
    assert.strictEqual(r.restarts, 1, 'exactly one actor restarts the hub');
});

test('hub never takes the account: previous account written back, report says why', async () => {
    const r = await scenario('never', { maxWaitMs: 20_000 });
    assert.strictEqual(r.result.confirmed, false, JSON.stringify(r));
    assert.strictEqual(r.store, OLD, 'store rolled back');
    assert.match(r.report, /did not take the account within \d+ s/);
    assert.match(r.report, /credential store: the new account/);
    assert.match(r.report, /this window's hub: restarted, answers with the previous account/);
    assert.match(r.report, /last hub action: .*Restart RPC 1\/2/);
    assert.match(r.report, /credential store before the switch: JSON with a token, \d+ bytes/);
    assert.doesNotMatch(r.report, /@/, 'no address in the report');
});

test('no hub for this window: nothing written', async () => {
    const r = await scenario('reload', { noHub: true });
    assert.strictEqual(r.result.confirmed, false);
    assert.strictEqual(r.store, OLD, 'store untouched');
    assert.match(r.report, /was not found, so the account was not written/);
});

// ── Cases found in review of PR #86 ──

test('third switch in 10 min (Restart budget spent): verification resumes after the host restart and confirms', async () => {
    const r = await scenario('restartOnly', { budgetSpent: true });
    assert.strictEqual(r.hostRestarts, 1, JSON.stringify(r));
    assert.strictEqual(r.restarts, 0, 'no Restart RPC past the budget');
    assert.strictEqual(r.store, NEW);
    assert.strictEqual(r.hubEmail, NEW);
    assert.ok(r.shown.some(m => /Switched to new@/.test(m)), JSON.stringify(r.shown));
    assert.strictEqual(r.pending, 0, 'handed-over verification consumed');
    assert.deepStrictEqual(globals.get('agy.pendingVerifyKeys'), {}, 'key list emptied');
    assert.strictEqual(thisWindow.size, 0, 'window id cleared');
});

test('third switch in 10 min, hub never takes it: undone after the host restart, no second restart', async () => {
    const r = await scenario('never', { budgetSpent: true, maxWaitMs: 15_000 });
    assert.strictEqual(r.hostRestarts, 1, JSON.stringify(r));
    assert.strictEqual(r.store, OLD, 'store rolled back');
    assert.match(r.report, /did not take the account within \d+ s/);
    assert.strictEqual(r.pending, 0);
});

test('another window already on the account does not confirm for this window\'s hub', async () => {
    const r = await scenario('never', { maxWaitMs: 15_000, discovery: () => [{ pid: '999999', email: NEW }] });
    assert.strictEqual(r.result.confirmed, false, JSON.stringify(r));
    assert.strictEqual(r.store, OLD, 'store rolled back');
});

test('macOS: own hub alone does not confirm while another window\'s hub is out of sight', async () => {
    const r = await scenario('reload', { verify: false, maxWaitMs: 8_000,
        discovery: (n, own) => n === 0 ? [{ pid: own, email: OLD }, { pid: '999999', email: OLD }] : [] });
    assert.strictEqual(r.result.confirmed, false, JSON.stringify(r));
    assert.strictEqual(r.store, NEW, 'macOS keeps the store');
    assert.match(r.report, /did not reach every window/);
});

test('rollback does not overwrite a newer switch that landed meanwhile', async () => {
    const r = await scenario('never', { maxWaitMs: 15_000, tweak: (s) => {
        const diag = s.agyDiagnosis;
        s.agyDiagnosis = async function (...a) {
            const d = await diag.apply(this, a);
            fs.writeFileSync(storeFile, storeJson(THIRD)); // another window's switch
            return d;
        };
    } });
    assert.strictEqual(r.result.superseded, true, JSON.stringify(r));
    assert.strictEqual(r.store, THIRD, 'newer switch kept');
});

test('hub still restarting at the minute mark is waited for, not undone', async () => {
    const r = await scenario('restartOnly', { respawnMs: 15_000, maxWaitMs: 20_000 });
    assert.strictEqual(r.result.confirmed, true, JSON.stringify(r));
    assert.strictEqual(r.store, NEW);
    assert.strictEqual(r.restarts, 1, 'one Restart, no second one after an undo');
});

test('a write that fails half way is put back', async () => {
    const write = agyAuth.writeAgyToken;
    agyAuth.writeAgyToken = async ({ email }) => { writeStore(storeJson(email)); throw new Error('EPERM rename'); };
    try {
        const r = await scenario('reload');
        assert.ok(r.error, 'the failure reaches the caller');
        assert.strictEqual(r.store, OLD, 'previous account written back');
    } finally {
        agyAuth.writeAgyToken = write;
    }
});

test('a pending verification left by a closed window is swept once expired', async () => {
    secrets.clear(); globals.clear();
    thisWindow.clear();
    secrets.set('agy.pendingVerify.closed-window', '{}');
    secrets.set('agy.pendingVerify.live-window', '{}');
    globals.set('agy.pendingVerifyKeys', { 'agy.pendingVerify.closed-window': Date.now() - 10 * 60_000, 'agy.pendingVerify.live-window': Date.now() });
    await service().resumeAgySwitch();
    assert.ok(!secrets.has('agy.pendingVerify.closed-window'), 'expired record removed');
    assert.ok(secrets.has('agy.pendingVerify.live-window'), 'a live window keeps its own');
});

// The real restoreAgyStore, run with HOME on a temp folder. Only the token
// file is exercised: keyring undefined keeps the real keychain untouched.
test('restore removes only what positively was not there', () => {
    const { execFileSync } = require('child_process');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-restore-home-'));
    const file = path.join(home, '.gemini', 'jetski-standalone-oauth-token');
    const run = (snap) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'written by the switch');
        execFileSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(OUT, 'agyAuth.js'))}).restoreAgyStore(${JSON.stringify(snap)}).catch(e => { console.error(e); process.exit(1); })`],
            { env: { ...process.env, HOME: home, USERPROFILE: home } });
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    };
    try {
        assert.strictEqual(run({}), 'written by the switch', 'unreadable before: left alone');
        assert.strictEqual(run({ file: null }), null, 'absent before: removed');
        assert.strictEqual(run({ file: 'previous' }), 'previous', 'present before: put back');
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

test('undo waits for another window holding the store lock, then sees its switch', async () => {
    const r = await scenario('never', { maxWaitMs: 15_000, tweak: (s) => {
        const diag = s.agyDiagnosis;
        s.agyDiagnosis = async function (...a) {
            const d = await diag.apply(this, a);
            // Another window is mid-write: it holds the lock and lands THIRD a second later.
            let release;
            const held = agyAuth.withAgyStoreLock(() => new Promise(r => { release = r; }));
            await sleep(50);
            setTimeout(() => { fs.writeFileSync(storeFile, storeJson(THIRD)); release(); }, 1_000);
            void held;
            return d;
        };
    } });
    assert.strictEqual(r.result.superseded, true, JSON.stringify(r));
    assert.strictEqual(r.store, THIRD);
});

test('store lock: serialises holders, takes over a stale one', async () => {
    const order = [];
    const a = agyAuth.withAgyStoreLock(async () => { order.push('a+'); await sleep(300); order.push('a-'); });
    await sleep(20);
    const b = agyAuth.withAgyStoreLock(async () => { order.push('b+'); order.push('b-'); });
    await Promise.all([a, b]);
    assert.deepStrictEqual(order, ['a+', 'a-', 'b+', 'b-']);
    // A holder that died: the directory stays, older than staleMs.
    fs.mkdirSync(agyAuth.AGY_STORE_LOCK.dir);
    const old = (Date.now() - 120_000) / 1000;
    fs.utimesSync(agyAuth.AGY_STORE_LOCK.dir, old, old);
    assert.strictEqual(await agyAuth.withAgyStoreLock(async () => 'taken'), 'taken');
    assert.ok(!fs.existsSync(agyAuth.AGY_STORE_LOCK.dir), 'released');
});

// The real snapshot code under another platform's tools, in a child process
// with HOME on a temp folder and a fake tool first on PATH. The real
// keychain is never touched.
function snapshotAs(platform, tool, script) {
    const { execFileSync } = require('child_process');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-snap-'));
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    try {
        const out = execFileSync(process.execPath, ['-e', `
            Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
            const a = require(${JSON.stringify(path.join(OUT, 'agyAuth.js'))});
            a.snapshotAgyStore().then(s => console.log(JSON.stringify({ keyring: s.keyring === undefined ? 'UNREAD' : s.keyring, complete: a.snapshotComplete(s) })));`],
            { env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
        return JSON.parse(out.toString());
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
}

test('Linux snapshot: absent only when secret-tool search finds nothing', () => {
    // lookup misses (exit 1) in both; search: empty success vs error.
    assert.deepStrictEqual(snapshotAs('linux', 'secret-tool', 'case "$1" in lookup) exit 1;; search) exit 0;; esac'),
        { keyring: null, complete: true });
    assert.deepStrictEqual(snapshotAs('linux', 'secret-tool', 'case "$1" in lookup) exit 1;; search) echo "Cannot autolaunch D-Bus" >&2; exit 1;; esac'),
        { keyring: 'UNREAD', complete: false });
    assert.deepStrictEqual(snapshotAs('linux', 'secret-tool', 'case "$1" in lookup) printf "{}";; esac'),
        { keyring: '{}', complete: true });
});

test('Windows snapshot: a failed CredRead is unread, not absent (real script under pwsh)', { skip: !require('fs').existsSync('/opt/homebrew/bin/pwsh') && 'pwsh not installed' }, () => {
    // The real PowerShell script and AgCred type; advapi32 is not there on macOS, so the call fails.
    const r = snapshotAs('win32', 'powershell.exe', 'exec pwsh "$@"');
    assert.deepStrictEqual(r, { keyring: 'UNREAD', complete: false });
});

test('verified switch writes nothing when the current sign-in cannot be read', async () => {
    const snap = agyAuth.snapshotAgyStore;
    agyAuth.snapshotAgyStore = async () => ({ keyring: undefined, file: storeJson(OLD) });
    try {
        const r = await scenario('reload');
        assert.strictEqual(r.result.confirmed, false);
        assert.strictEqual(r.store, OLD, 'nothing written');
        assert.match(r.report, /could not be read, so the account was not written/);
        assert.match(r.report, /credential store: unreadable/);
    } finally {
        agyAuth.snapshotAgyStore = snap;
    }
});

// ── macOS (store layout not verified): the paths that must confirm ──

test('macOS, one window, discovery empty: confirms on this window\'s hub', async () => {
    const r = await scenario('reload', { verify: false });
    assert.strictEqual(r.result.confirmed, true, JSON.stringify(r));
    assert.strictEqual(r.store, NEW);
    assert.strictEqual(r.restarts, 0);
});

test('macOS, one window, but another window\'s hub in the process list: does not confirm on its own', async () => {
    const r = await scenario('reload', { verify: false, maxWaitMs: 6_000, otherWindowHubs: 1 });
    assert.strictEqual(r.result.confirmed, false, JSON.stringify(r));
});

test('macOS, two windows, both hubs move: confirms', async () => {
    // The other window's hub moves 3 s after the switch starts.
    let t0 = 0;
    const r = await scenario('reload', { verify: false, discovery: (n, own) => {
        if (n === 0) { t0 = Date.now(); return [{ pid: own, email: OLD }, { pid: '999999', email: OLD }]; }
        const other = Date.now() - t0 > 3_000 ? NEW : OLD;
        return [{ pid: own, email: readEmail() === NEW && Date.now() - t0 > 2_500 ? NEW : OLD }, { pid: '999999', email: other }];
    } });
    assert.strictEqual(r.result.confirmed, true, JSON.stringify(r));
    assert.ok(r.ms >= 3_000, 'waited for the other window');
});

test('macOS, Restart budget spent: confirms while this window\'s agent reloads, nothing handed over', async () => {
    const r = await scenario('restartOnly', { verify: false, budgetSpent: true });
    assert.strictEqual(r.result.confirmed, true, JSON.stringify(r));
    assert.ok(r.shown.some(m => /reloading this window's agent/.test(m)), JSON.stringify(r.shown));
    assert.strictEqual(r.hostRestarts, 1);
    assert.strictEqual(r.pending, 0);
    assert.strictEqual(r.hubEmail, NEW, 'new host\'s hub on the account');
});
