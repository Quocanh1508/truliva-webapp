#!/usr/bin/env node
/**
 * Kiểm tra cảnh báo OFFLINE, UNSTABLE_CONNECTION và tần suất gửi mặc định (1 giờ/lần) trong src/services/mqttService.ts.
 * Broker, DB và đồng hồ đều là giả: không kết nối MQTT, không đọc/ghi DB, chạy được ở mọi nơi.
 *
 *   node scripts/verify_offline_alert_delay.js
 */
process.env.MQTT_PASSWORD = 'fake';
require('ts-node/register/transpile-only');
const assert = require('assert');
const path = require('path');
const { EventEmitter } = require('events');
const { mock } = require('node:test');

const MIN = 60 * 1000;
const src = p => path.resolve(__dirname, '../src', p);
const stub = (id, exports) => {
  const filename = require.resolve(id);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
};

let device, alerts, telemetry, sent, day = 0;
const matches = (a, w) => w.alertType === a.alertType && w.isResolved === a.isResolved
  && (!w.resolvedAt || a.resolvedAt >= w.resolvedAt.gte);
const prisma = {
  iotDevice: {
    findUnique: async () => ({ ...device }),
    update: async ({ data }) => Object.assign(device, data),
    updateMany: async ({ where, data }) => (isStale(where) ? (Object.assign(device, data), { count: 1 }) : { count: 0 }),
    findMany: async ({ where }) => (where.latestPayloadAt
      ? (device.latestPayloadAt >= where.latestPayloadAt.gte ? [{ ...device }] : [])
      : (isStale(where) ? [{ ...device }] : [])),
  },
  iotTelemetry: {
    findFirst: async ({ where }) => telemetry.filter(t => t.recordedAt <= where.recordedAt.lte).pop() || null,
    create: async ({ data }) => { telemetry.push(data); },
  },
  serial: { findUnique: async () => null },
  serviceReport: { findFirst: async () => null },
  order: { findFirst: async () => null },
  // mergeDeviceConfig truyền (patch, id); updateLastCommand truyền (patch, id, requestId)
  $executeRaw: async (_sql, patch, _id, requestId) => {
    if (!requestId) device.configJson = { ...device.configJson, ...JSON.parse(patch) };
  },
  iotAlert: {
    findFirst: async ({ where }) => alerts.find(a => matches(a, where)) || null,
    create: async ({ data }) => { alerts.push({ ...data, isResolved: false }); },
    updateMany: async ({ where, data }) => alerts
      .filter(a => where.alertType.in.includes(a.alertType) && !a.isResolved)
      .forEach(a => Object.assign(a, data)),
  },
};

const isStale = w => device.isOnline && device.lastSeenAt < w.lastSeenAt.lt;

const client = Object.assign(new EventEmitter(), {
  connected: true, subscribe() {}, end() {},
  publish(topic, payload, _opts, cb) { sent.push(JSON.parse(payload)); cb(); },
});
stub('mqtt', { __esModule: true, default: { connect: () => client } });
stub(src('config/database.ts'), { __esModule: true, default: prisma });
stub(src('utils/logger.ts'), { __esModule: true, default: { info() {}, warn() {}, debug() {}, error: (...a) => { throw new Error(JSON.stringify(a)); } } });
stub(src('services/notificationService.ts'), {});
stub(src('services/webPushService.ts'), {});
stub(src('services/reportService.ts'), {});
const { startMqttService, stopMqttService, publishCommand } = require(src('services/mqttService.ts'));

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const status = async online => {
  client.emit('message', 'truliva/devices/TEST/status', Buffer.from(JSON.stringify({ online })));
  await flush();
};
const send = async data => {
  client.emit('message', 'truliva/devices/TEST/telemetry', Buffer.from(JSON.stringify({ sn: 'TEST', tdsOut: 5, ppc: 90, ro: 90, cto: 90, uart_ok: true, ...data })));
  await flush();
};
const wait = async ms => { mock.timers.tick(ms); await flush(); };
const open = type => alerts.filter(a => a.alertType === type && !a.isResolved).length;

async function test(name, fn) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.UTC(2026, 0, ++day) }); // luôn tiến: service nhớ mốc thời gian qua các kịch bản
  device = { id: 'd1', serialNumber: 'TEST', isOnline: true, isMuted: false, isArchived: false, latestPayload: {}, lastSeenAt: new Date(), configJson: null };
  alerts = [];
  telemetry = [];
  sent = [];
  process.env.NODE_ENV = 'production';
  client.removeAllListeners();
  startMqttService();
  await fn();
  stopMqttService();
  mock.timers.reset();
  console.log(`✅ ${name}`);
}

(async () => {
  await test('offline rồi online ngay: không báo OFFLINE', async () => {
    for (let i = 0; i < 30; i++) { await status(false); await status(true); await send({ interval: 5 }); await wait(2 * MIN); }
    assert.equal(alerts.filter(a => a.alertType === 'OFFLINE').length, 0);
  });

  await test('mất kết nối thật: báo đúng 1 lần, sau 5 phút', async () => {
    await status(false);
    assert.equal(device.isOnline, false, 'trạng thái online phải đổi ngay, chỉ cảnh báo mới chờ');
    await wait(5 * MIN - 1000);
    assert.equal(open('OFFLINE'), 0);
    await wait(1000);
    assert.equal(open('OFFLINE'), 1);
    await status(false);
    await wait(10 * MIN);
    assert.equal(alerts.length, 1);
  });

  await test('rớt lại ngay trước hạn: tính lại từ lần rớt mới', async () => {
    await status(false);
    await wait(4 * MIN);
    await status(true);
    await status(false);
    await wait(4 * MIN);
    assert.equal(open('OFFLINE'), 0);
    await wait(1 * MIN);
    assert.equal(open('OFFLINE'), 1);
  });

  await test('status offline lặp lại (retained) không dời hạn báo', async () => {
    await status(false);
    await wait(4 * MIN);
    await status(false);
    await wait(1 * MIN);
    assert.equal(open('OFFLINE'), 1);
  });

  await test('tắt thông báo / lưu trữ trong lúc chờ: không báo', async () => {
    for (const flag of ['isMuted', 'isArchived']) {
      device.isMuted = device.isArchived = false;
      await status(false);
      device[flag] = true;
      await wait(6 * MIN);
      assert.equal(alerts.length, 0, flag);
    }
  });

  await test('chập chờn: mở khi rớt >= 6 lần/giờ, đóng khi < 3, không báo máy đã tắt thông báo', async () => {
    const check = async (before, now) => {
      telemetry = [{ recordedAt: new Date(Date.now() - 60 * MIN), rawPayload: { reconnects: before } }];
      Object.assign(device, { latestPayload: { reconnects: now }, latestPayloadAt: new Date(), lastSeenAt: new Date() });
      await wait(5 * MIN);
      return open('UNSTABLE_CONNECTION');
    };
    assert.equal(await check(100, 105), 0);
    device.isMuted = true;
    assert.equal(await check(100, 125), 0);
    device.isMuted = false;
    assert.equal(await check(100, 106), 1);
    assert.equal(await check(100, 125), 1);
    assert.equal(await check(100, 103), 1, 'từ 3 đến 5 lần: giữ nguyên');
    assert.equal(await check(100, 102), 0);
    await wait(20 * MIN);
    assert.equal(await check(500, 2), 0, 'chip khởi động lại, bộ đếm về 0');
    assert.equal(await check(undefined, undefined), 0, 'firmware cũ không gửi bộ đếm');
  });

  await test('máy gửi 1 giờ/lần: chập chờn vẫn mở, giữ và tự đóng đúng', async () => {
    const hourly = async reconnects => {
      await send({ interval: 3600, uptime: 90000, reconnects });
      for (let i = 0; i < 12; i++) await wait(5 * MIN);
      return open('UNSTABLE_CONNECTION');
    };
    assert.equal(await hourly(0), 0, 'chưa đủ 1 giờ dữ liệu');
    assert.equal(await hourly(25), 1);
    assert.match(alerts[0].message, /rớt khoảng 25 lần mỗi giờ/);
    assert.equal(await hourly(50), 1);
    await wait(60 * MIN); // mất 1 gói: 50 lần trong 2 giờ = 25 lần/giờ
    assert.equal(await hourly(100), 1);
    assert.equal(await hourly(101), 0);
    assert.equal(open('OFFLINE'), 0);
  });

  await test('OFFLINE do im lặng: 30 phút với máy gửi dày, 150 phút với máy gửi 1 giờ/lần', async () => {
    for (const [interval, limit] of [[5, 30], [300, 30], [3600, 150]]) {
      alerts = [];
      await send({ interval, uptime: 60 });
      for (let t = 0; t < limit; t += 5) await wait(5 * MIN);
      assert.equal(open('OFFLINE'), 0, `interval ${interval}: chưa tới ${limit} phút`);
      await wait(5 * MIN);
      assert.equal(open('OFFLINE'), 1, `interval ${interval}: quá ${limit} phút`);
      assert.ok(alerts[0].message.includes(`> ${limit} phút`));
      assert.equal(device.isOnline, false);
      await wait(20 * MIN);
    }
  });

  await test('tần suất mặc định: tự gửi set_interval 3600 đúng lúc, không lặp', async () => {
    await send({ interval: 5, uptime: 60 });
    await send({ interval: 5 });
    await send({ uptime: 90000 });
    assert.equal(sent.length, 0, 'máy mới khởi động / không báo uptime / không báo interval: chưa gửi');
    await send({ interval: 5, uptime: 1800 });
    assert.deepEqual([sent.length, sent[0].cmd, sent[0].interval], [1, 'set_interval', 3600]);
    await send({ interval: 5, uptime: 1805 });
    assert.equal(sent.length, 1, 'chưa gửi lại ngay');
    await wait(15 * MIN);
    await send({ interval: 5, uptime: 2705 });
    assert.equal(sent.length, 2, 'lệnh bị mất: gửi lại sau 15 phút');
    await wait(15 * MIN);
    await send({ interval: 3600, uptime: 3605 });
    assert.equal(sent.length, 2, 'đã đúng tần suất');
  });

  await test('admin đặt riêng thì giữ; sandbox và máy lưu trữ không bao giờ tự gửi', async () => {
    await publishCommand(device, 'set_interval', { interval: 60 }, 'admin');
    await send({ interval: 60, uptime: 90000 }); // gói tới trước cả phản hồi của chip
    assert.equal(sent.length, 1, 'không kéo về 3600');
    await send({ interval: 3600, uptime: 90000 });
    assert.equal(sent[1].interval, 60, 'chip chưa nhận lệnh của admin: gửi lại đúng mức admin đặt');
    device.configJson = null;
    await wait(60 * MIN);
    for (const env of ['staging', 'development', '']) {
      process.env.NODE_ENV = env;
      await send({ interval: 5, uptime: 90000 });
    }
    process.env.NODE_ENV = 'production';
    device.isArchived = true;
    await send({ interval: 5, uptime: 90000 });
    assert.equal(sent.length, 2);
  });
})().catch(e => { console.error('❌', e); process.exit(1); });
