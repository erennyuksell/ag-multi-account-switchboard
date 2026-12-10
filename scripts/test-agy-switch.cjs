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
const vscodeStub = new Proxy({}, {
    get: (_t, p) => {
        if (p === 'window') return new Proxy({}, { get: (_w, q) => (String(q).startsWith('show') ? async () => undefined : noop) });
        if (p === 'commands') return { executeCommand: async (c) => { executed.push(c); }, registerCommand: noop };
        if (p === 'extensions') return { getExtension: () => undefined };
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
// No language-server discovery: the switch must rely on this window's hub.
lsClient.findLSEndpoints = async () => [];
lsClient.invalidateLsEndpointCache = () => {};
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

function service() {
    const s = Object.create(AccountSwitchService.prototype);
    s.switchGeneration = 0;
    s.scheduleTokenRenewal = () => {};
    s.pushUserStatusToUSS = async () => {};
    return s;
}
const uss = { OAuthPreferences: { setOAuthTokenInfo: async () => {} } };
const opts = { email: NEW, name: 'New', accessToken: 'a', refreshToken: 'r', expiryTimestamp: Math.floor(Date.now() / 1000) + 3600 };

async function scenario(mode, { respawnMs = 1_000, maxWaitMs = 60_000, noHub = false } = {}) {
    fs.writeFileSync(storeFile, storeJson(OLD));
    fs.writeFileSync(eventsFile, '');
    Object.assign(agyHub.agyState, { switching: false, hostRestartPending: false, lastHubAction: '', lastReport: '', devForceVerify: true, devFailSwitch: false });
    AccountSwitchService.AGY_MAX_WAIT_MS = maxWaitMs;
    AccountSwitchService.AGY_HUB_APPEAR_MS = 1_000;
    keeper = new agyHub.AgyHubKeeper(() => {});
    let pidBefore = null;
    if (!noHub) { startHub(mode, respawnMs); pidBefore = (await waitForHub()).pid; }
    const t0 = Date.now();
    try {
        const result = await service().switchAgy(opts, 0, uss);
        const own = await agyHub.findOwnHub();
        return {
            result, ms: Date.now() - t0, store: readEmail(),
            hubEmail: own ? await agyHub.hubIdentity(own).catch(() => '') : '',
            pidChanged: own ? own.pid !== pidBefore : null,
            restarts: events().filter(e => e.name === 'Restart').length,
            report: agyHub.agyState.lastReport,
        };
    } finally {
        keeper.dispose(); keeper = null;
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
    assert.match(r.report, /did not take the account within 60 s/);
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
