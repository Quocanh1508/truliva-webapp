import test from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import { installMockPrisma } from './_mockEnv';

installMockPrisma();

import { MemoryManager } from '../../src/services/agent/memoryManager';
import { invalidateAgentConfigCache } from '../../src/services/agent/promptBuilder';
import { pickImagesForTurn, runAgentTurn } from '../../src/services/agent/agentOrchestrator';
import { lookupCatalog, pickProductImages } from '../../src/services/agent/tools/catalogTool';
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

test('Step 6.5: mã gõ liền khớp tên có dấu gạch (YDZ5301D ↔ YDZ-5301D) ở cả giá lẫn ảnh', async () => {
  const YDZ = 'https://content.pancake.vn/ydz.jpg';
  const posRows = [
    { name: 'Máy nóng lạnh Truliva Lavita YDZ-5301D', sku: 'P9', sellingPrice: 5990000, category: 'Water CT Device', imageUrl: YDZ },
    { name: 'Máy lọc nước Truliva UR5301X', sku: 'P10', sellingPrice: 1, category: 'x', imageUrl: 'https://x/khac.png' },
  ];
  const wheres: any[] = [];
  const prisma = {
    shopProduct: { findMany: async () => [] },
    product: { findMany: async (args: any) => { wheres.push(args.where); return posRows; } },
    productCombo: { findMany: async () => [] },
  };
  const res = await lookupCatalog({ models: ['YDZ5301D'], syncCatalog: true }, { prisma: prisma as any });
  assert.ok(JSON.stringify(wheres[0]).includes('"5301"'), 'DB phải được hỏi theo phần số');
  assert.ok(res.catalogText.includes('YDZ-5301D'), 'bảng giá phải có máy YDZ-5301D');
  assert.ok(!res.catalogText.includes('UR5301X'), 'không lẫn máy khác cùng phần số');
  assert.deepEqual(res.productImages.map((i) => i.url), [YDZ]);

  const pick = (detected: string[], prev: string[]) =>
    pickImagesForTurn({ intent: 'PRODUCT_PRICE_SPEC', text: 'giá', detectedModels: detected, previousActiveModels: prev, catalogImages: res.productImages });
  assert.equal(pick(['YDZ5301D'], ['YDZ-5301D']).length, 0, 'cùng máy, khác cách gõ: không gửi lại');
});

test('Step 6.6: "máy 5840" (không tiền tố) được nhận là mã máy nên có giá + ảnh; giá/năm/SĐT thì không', async () => {
  const { detectModelsInText, routeIntent } = await import('../../src/services/agent/intentRouter');
  assert.deepEqual(detectModelsInText('mình xin thông tin sản phẩm máy 5840 nhé'), ['5840']);
  assert.deepEqual(detectModelsInText('cho xem mẫu máy lọc nước 61096 với'), ['61096']);
  assert.deepEqual(detectModelsInText('máy UR5840 với máy 5676'), ['UR5840', '5676']);
  assert.deepEqual(detectModelsInText('máy UR5840 hay máy 5840 vậy'), ['UR5840']);
  assert.deepEqual(detectModelsInText('máy giá 5.840.000 đúng không, năm 2026 có km không'), []);
  assert.deepEqual(detectModelsInText('máy 0912345678 gọi em'), []);
  assert.equal(routeIntent({ text: 'mình xin thông tin sản phẩm máy 5840 nhé', imageCount: 0, activeModels: [] }).intent, 'PRODUCT_PRICE_SPEC');

  const shop = [{ name: 'Máy Lọc Nước Âm Tủ Bếp Truliva UR5840', sku: 'UR5840', images: ['https://cdn.hstatic.net/5840.png'] }];
  const imgs = pickProductImages(['5840'], shop, []);
  assert.deepEqual(imgs.map((i) => i.url), ['https://cdn.hstatic.net/5840.png']);
  const pick = (detected: string[], prev: string[]) =>
    pickImagesForTurn({ intent: 'PRODUCT_PRICE_SPEC', text: 'giá', detectedModels: detected, previousActiveModels: prev, catalogImages: pickProductImages(detected, shop, []) });
  assert.equal(pick(['5840'], []).length, 1);
  assert.equal(pick(['UR5840'], ['5840']).length, 0, '"5840" rồi "UR5840" là cùng máy: không gửi lại');
});

test('Step 6.7: khách xin ảnh lắp đặt/thực tế thì không gửi ảnh catalog thay vào, Gemini được dặn không mô tả ảnh', async () => {
  const { isUnavailablePhotoRequest } = await import('../../src/services/agent/agentOrchestrator');
  assert.equal(isUnavailablePhotoRequest('bạn có ảnh lắp đặt máy ko'), true);
  assert.equal(isUnavailablePhotoRequest('cho xem hình thực tế nhà khách dùng'), true);
  assert.equal(isUnavailablePhotoRequest('cho mình xem hình máy với'), false);
  assert.equal(isUnavailablePhotoRequest('có lắp đặt tận nhà không'), false, 'hỏi dịch vụ lắp đặt, không xin ảnh');
  const catalogImages = [{ model: 'UR5840', name: 'Máy UR5840', url: 'u' }];
  assert.deepEqual(
    pickImagesForTurn({ intent: 'GENERAL_INQUIRY', text: 'bạn có ảnh lắp đặt máy ko', detectedModels: [], previousActiveModels: ['UR5840'], catalogImages }),
    []
  );

  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  invalidateAgentConfigCache();
  try {
    const prompts: string[] = [];
    const prisma = {
      aiBotConfig: { findUnique: async () => ({ isEnabled: true, syncCatalog: true, hotline: '1900 63 84 63', faqs: [] }) },
      aiChatSession: { findUnique: async () => null, findFirst: async () => null, create: async () => ({ id: 's' }), update: async () => ({ id: 's' }) },
      aiChatMessage: { create: async () => ({ id: 'm' }) },
      shopProduct: { findMany: async () => [{ name: 'Máy Lọc Nước Âm Tủ Bếp Truliva UR5840', sku: 'UR5840', price: 1, images: ['https://cdn.hstatic.net/5840.png'] }] },
      product: { findMany: async () => [] },
      productCombo: { findMany: async () => [] },
    };
    const httpPost = (async (_url: string, body: any) => {
      prompts.push(JSON.stringify(body?.systemInstruction || body?.system_instruction || ''));
      return { data: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Dạ vâng ạ.' }] } }], usageMetadata: {} } };
    }) as any;
    const deps = { prisma: prisma as any, memoryManager: new MemoryManager(false), searchRagFn: (async () => []) as any, httpPost };
    const r1 = await runAgentTurn({ channel: 'FACEBOOK', sessionKey: 'FB_LAP', message: 'máy 5840 giá sao' }, deps);
    assert.equal(r1.imageUrls.length, 1);
    assert.ok(prompts[0].includes('KHÔNG phải ảnh lắp đặt'), 'ảnh catalog phải được nói rõ không phải ảnh lắp đặt');
    const r2 = await runAgentTurn({ channel: 'FACEBOOK', sessionKey: 'FB_LAP', message: 'bạn có ảnh lắp đặt máy ko' }, deps);
    assert.deepEqual(r2.imageUrls, []);
    assert.ok(prompts[1].includes('chưa có sẵn ảnh loại đó'));
  } finally {
    process.env.GEMINI_API_KEY = prevKey;
  }
});

test('Step 6.8: bỏ dòng mô tả hành động gửi ảnh mà Gemini tự chèn', async () => {
  const { sanitizeAgentOutput } = await import('../../src/services/agent/outputFallback');
  assert.equal(
    sanitizeAgentOutput('Dạ em gửi anh/chị hình máy UR5840 nhé: [Gửi ảnh catalog máy lọc nước Truliva UR5840] Tủ bếp nhà mình rộng không ạ?', 0),
    'Dạ em gửi anh/chị hình máy UR5840 nhé: Tủ bếp nhà mình rộng không ạ?'
  );
  assert.equal(sanitizeAgentOutput('Dạ ngay đây ạ: (Truliva gửi hình ảnh sản phẩm máy lọc nước Truliva UR5840) Mẫu này gọn ạ.', 0), 'Dạ ngay đây ạ: Mẫu này gọn ạ.');
  assert.equal(sanitizeAgentOutput('Dạ xem hình nhé ạ:\n*[Gửi ảnh catalog UR5840]* Mẫu này gọn ạ.', 0), 'Dạ xem hình nhé ạ:\nMẫu này gọn ạ.');
  const keep = 'Giá 14.400.000 đ (đã gồm lắp đặt) ạ, lõi số 1 (PP 5 micron) thay 6 tháng.';
  assert.equal(sanitizeAgentOutput(keep, 0), keep);
});
