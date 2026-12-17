import test from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import { installMockPrisma } from './_mockEnv';

installMockPrisma();

import { MemoryManager } from '../../src/services/agent/memoryManager';
import { invalidateAgentConfigCache } from '../../src/services/agent/promptBuilder';
import { pickImagesForTurn, runAgentTurn } from '../../src/services/agent/agentOrchestrator';
import { pickProductImages } from '../../src/services/agent/tools/catalogTool';
import {
  clearFacebookBotRuntimeStateForTests,
  handleFacebookPageEcho,
  isPausedForHumanSales,
  sendFacebookImage,
} from '../../src/services/facebookAiBot';

const SHOP_3626 = 'https://cdn.hstatic.net/eco_3626.png';
const POS_W6412 = 'https://content.pancake.vn/w6412.png';

test('Step 6.1: pickProductImages ưu tiên ảnh shop, bỏ lõi lọc, dùng ảnh POS khi shop không có', () => {
  const shop = [
    { name: 'Lõi Lọc Truliva RO UR3626 Eco', sku: 'L1', images: ['https://cdn.hstatic.net/loi.jpg'] },
    { name: 'Máy Lọc Nước Âm Tủ Bếp Truliva UR3626', sku: 'M1', images: [SHOP_3626, 'https://x/2.png'] },
  ];
  const pos = [
    { name: 'Máy lọc nước Truliva UR3626', sku: 'P1', imageUrl: 'https://content.pancake.vn/3626.png' },
    { name: 'Giải pháp - Máy lọc nước nóng lạnh treo tường Truliva W6412 ECO', sku: 'P2', imageUrl: POS_W6412 },
    { name: 'Máy lọc nước Truliva UR5840', sku: 'P3', imageUrl: 'http://khong-https/5840.png' },
  ];
  assert.deepEqual(
    pickProductImages(['W6412', 'UR3626', 'UR5840', 'UR9999'], shop, pos).map((i) => [i.model, i.url]),
    [['W6412', POS_W6412], ['UR3626', SHOP_3626]]
  );
});

test('Step 6.2: pickImagesForTurn chỉ gửi khi hỏi máy lần đầu hoặc xin ảnh, không gửi khi báo lỗi', () => {
  const catalogImages = [
    { model: 'UR3626', name: 'Máy UR3626', url: 'u1' },
    { model: 'UR5840', name: 'Máy UR5840', url: 'u2' },
    { model: 'UR5676', name: 'Máy UR5676', url: 'u3' },
  ];
  const base = { intent: 'PRODUCT_PRICE_SPEC', text: 'giá máy', catalogImages };
  const urls = (p: any) => pickImagesForTurn({ ...base, ...p }).map((i) => i.url);
  assert.deepEqual(urls({ detectedModels: ['UR3626'], previousActiveModels: [] }), ['u1']);
  assert.deepEqual(urls({ detectedModels: ['UR3626'], previousActiveModels: ['UR3626'] }), []);
  assert.deepEqual(urls({ text: 'cho mình xem hình máy với', detectedModels: [], previousActiveModels: ['UR3626'] }), ['u1']);
  assert.deepEqual(urls({ text: 'anh hỏi giá', detectedModels: [], previousActiveModels: ['UR3626'] }), []);
  assert.deepEqual(urls({ detectedModels: ['UR3626', 'UR5840', 'UR5676'], previousActiveModels: [] }), ['u1', 'u2']);
  assert.deepEqual(urls({ intent: 'TROUBLESHOOT_URGENT', detectedModels: ['UR3626'], previousActiveModels: [] }), []);
  assert.deepEqual(urls({ intent: 'VISUAL_INQUIRY', detectedModels: ['UR3626'], previousActiveModels: [] }), []);
});

test('Step 6.3: runAgentTurn trả imageUrls lần đầu hỏi máy, báo cho Gemini biết, lượt sau không gửi lại', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  invalidateAgentConfigCache();
  try {
    const prisma = {
      aiBotConfig: { findUnique: async () => ({ isEnabled: true, syncCatalog: true, hotline: '1900 63 84 63', faqs: [] }) },
      aiChatSession: {
        findUnique: async () => null,
        findFirst: async () => null,
        create: async () => ({ id: 'sess-img' }),
        update: async () => ({ id: 'sess-img' }),
      },
      aiChatMessage: { create: async () => ({ id: 'm' }) },
      shopProduct: {
        findMany: async () => [
          { name: 'Máy Lọc Nước Âm Tủ Bếp Truliva UR3626', sku: 'M1', price: 10900000, originalPrice: 12900000, images: [SHOP_3626] },
        ],
      },
      product: { findMany: async () => [] },
      productCombo: { findMany: async () => [] },
    };
    const prompts: string[] = [];
    const httpPost = (async (_url: string, body: any) => {
      prompts.push(JSON.stringify(body?.systemInstruction || body?.system_instruction || ''));
      return {
        data: {
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Dạ máy UR3626 giá 10.900.000 đ ạ.' }] } }],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
        },
      };
    }) as any;
    const deps = { prisma: prisma as any, memoryManager: new MemoryManager(false), searchRagFn: (async () => []) as any, httpPost };

    const r1 = await runAgentTurn({ channel: 'FACEBOOK', sessionKey: 'FB_IMG', message: 'Giá máy UR3626 bao nhiêu?' }, deps);
    assert.deepEqual(r1.imageUrls, [SHOP_3626]);
    assert.ok(prompts[0].includes('sẽ được gửi ngay sau câu trả lời này'), 'Gemini phải biết sẽ có ảnh gửi kèm');

    const r2 = await runAgentTurn({ channel: 'FACEBOOK', sessionKey: 'FB_IMG', message: 'UR3626 có trả góp không?' }, deps);
    assert.deepEqual(r2.imageUrls, []);
    assert.ok(!prompts[1].includes('sẽ được gửi ngay sau câu trả lời này'));

    const r3 = await runAgentTurn({ channel: 'FACEBOOK', sessionKey: 'FB_IMG', message: 'Gửi mình xem ảnh máy nhé' }, deps);
    assert.deepEqual(r3.imageUrls, [SHOP_3626]);
  } finally {
    process.env.GEMINI_API_KEY = prevKey;
  }
});

test('Step 6.4: echo ảnh của bot (không chữ, về trước message_id) không làm bot tạm dừng; ảnh của Sales thì có', async () => {
  clearFacebookBotRuntimeStateForTests();
  const prevToken = process.env.FB_PAGE_ACCESS_TOKEN;
  const prevPost = (axios as any).post;
  process.env.FB_PAGE_ACCESS_TOKEN = 'test_token';
  const payloads: any[] = [];
  try {
    (axios as any).post = async (_url: string, body: any) => {
      payloads.push(body);
      // Facebook bắn echo ngay trong lúc request gửi ảnh chưa trả về
      assert.equal(handleFacebookPageEcho({ recipientId: 'PSID_1', mid: 'MID_ECHO_IMG', hasAttachments: true }), false);
      return { data: { message_id: 'MID_IMG_1' } };
    };
    assert.equal(await sendFacebookImage('PSID_1', SHOP_3626), true);
    assert.deepEqual(payloads[0].message, { attachment: { type: 'image', payload: { url: SHOP_3626, is_reusable: true } } });
    assert.equal(isPausedForHumanSales('PSID_1'), false);

    // Gửi lỗi thì không được giữ lượt đánh dấu
    (axios as any).post = async () => { throw new Error('network'); };
    assert.equal(await sendFacebookImage('PSID_1', SHOP_3626), false);

    // Sales thật gửi ảnh sau đó → phải nhường quyền
    assert.equal(handleFacebookPageEcho({ recipientId: 'PSID_1', mid: 'MID_SALES_IMG', hasAttachments: true }), true);
    assert.equal(isPausedForHumanSales('PSID_1'), true);
  } finally {
    (axios as any).post = prevPost;
    if (prevToken === undefined) delete process.env.FB_PAGE_ACCESS_TOKEN;
    else process.env.FB_PAGE_ACCESS_TOKEN = prevToken;
    clearFacebookBotRuntimeStateForTests();
  }
});
