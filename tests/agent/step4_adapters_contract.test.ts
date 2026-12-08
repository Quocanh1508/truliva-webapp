import test from 'node:test';
import assert from 'node:assert/strict';
import { installMockPrisma } from './_mockEnv';

const mockPrisma = installMockPrisma();

import axios from 'axios';
import aiAssistantRouter from '../../src/routes/aiAssistant';
import {
  enqueueSenderTask,
  getActiveSenderLockCount,
  enqueueFacebookMessage,
  extractFacebookReferral,
  rememberFacebookAdReferral,
  processFacebookMessageWithAI,
  handleFacebookPageEcho,
  isPausedForHumanSales,
  clearFacebookBotRuntimeStateForTests,
  extractFacebookAttachmentContext,
} from '../../src/services/facebookAiBot';
import {
  pickPendingCustomerMessages,
  extractPancakeAdAndCardContext,
  hasRecentHumanSalesTakeover,
} from '../../src/services/pancakeChatPoller';
import { invalidateAgentConfigCache, loadAgentConfig } from '../../src/services/agent/promptBuilder';

function getRouteHandler(router: any, method: 'post' | 'put' | 'get', path: string) {
  const layer = (router.stack || []).find(
    (l: any) => l.route && l.route.path === path && l.route.methods?.[method]
  );
  assert.ok(layer, `Route ${method.toUpperCase()} ${path} must exist`);
  const stack = layer.route.stack || [];
  return stack[stack.length - 1].handle;
}

function createMockRes() {
  const result: { statusCode: number; body: any } = { statusCode: 200, body: null };
  const res: any = {
    status(code: number) {
      result.statusCode = code;
      return res;
    },
    json(payload: any) {
      result.body = payload;
      return res;
    },
  };
  return { res, result };
}

test('Step 4.1: POST /api/ai-assistant/test-chat preserves 100% API contract for AiAssistantManage.tsx (normal & Gemini fallback)', async () => {
  const handler = getRouteHandler(aiAssistantRouter, 'post', '/test-chat');
  const origKey = process.env.GEMINI_API_KEY;
  const origAxiosPost = axios.post;
  const origFindConfig = mockPrisma.aiBotConfig.findUnique;
  const origProducts = mockPrisma.product.findMany;
  const origCombos = mockPrisma.productCombo.findMany;
  const origQueryRaw = mockPrisma.$queryRawUnsafe;

  process.env.GEMINI_API_KEY = 'test-key';
  invalidateAgentConfigCache();

  mockPrisma.aiBotConfig.findUnique = async () => ({
    isEnabled: true,
    syncCatalog: true,
    hotline: '1900 63 84 63',
    workingHours: '08:00 - 18:00',
    address: '65 Đường 42-AP',
    systemPrompt: 'SYSTEM_PROMPT',
    knowledgeText: 'KNOWLEDGE',
    faqs: [],
  });
  mockPrisma.product.findMany = async () => [
    { name: 'Máy lọc nước Truliva UR3626', sku: 'UR3626', sellingPrice: 12900000, category: 'Máy lọc nước' },
  ];
  mockPrisma.productCombo.findMany = async () => [];
  mockPrisma.$queryRawUnsafe = async () => [
    {
      id: 'chunk-1',
      documentId: 'doc-1',
      chunkIndex: 0,
      content: 'UR3626 lưu lượng 1200L/h',
      vectorSimilarity: 0.88,
      textScore: 0.5,
      rrfScore: 0.031,
      sourceTitle: 'Spec UR3626',
      fileName: 'spec.pdf',
      metadata: { pageNumber: 1 },
    },
  ];

  try {
    // 1. Empty message -> 400
    const emptyCtx = createMockRes();
    await handler(
      { body: { message: '   ' }, user: { id: 'u1', fullName: 'Admin' } } as any,
      emptyCtx.res
    );
    assert.equal(emptyCtx.result.statusCode, 400);
    assert.equal(emptyCtx.result.body.success, false);

    // 2. Normal response -> exact JSON keys expected by AiAssistantManage.tsx
    (axios as any).post = async (url: string) => {
      if (url.includes(':embedContent')) {
        return { data: { embedding: { values: [0.1, 0.2] } } };
      }
      return {
        data: {
          candidates: [
            { finishReason: 'STOP', content: { parts: [{ text: 'Dạ UR3626 giá 12.900.000 đ.' }] } },
          ],
          usageMetadata: { promptTokenCount: 111, candidatesTokenCount: 22, totalTokenCount: 133 },
        },
      };
    };

    const okCtx = createMockRes();
    await handler(
      {
        body: {
          message: 'Giá máy UR3626 bao nhiêu?',
          history: [{ role: 'user', text: 'Xin chào' }, { role: 'model', text: 'Dạ chào anh!' }],
        },
        user: { id: 'admin-1', fullName: 'Quốc Anh' },
      } as any,
      okCtx.res
    );

    assert.equal(okCtx.result.statusCode, 200);
    const body = okCtx.result.body;
    assert.equal(body.success, true);
    assert.equal(body.reply, 'Dạ UR3626 giá 12.900.000 đ.');
    assert.equal(typeof body.sessionId, 'string');
    assert.equal(Array.isArray(body.retrievedChunks), true);
    assert.equal(body.retrievedChunks.length, 1);
    assert.equal(typeof body.retrievedChunks[0].rrfScore, 'number');
    assert.deepEqual(body.tokens, { promptTokens: 111, completionTokens: 22, totalTokens: 133 });
    assert.equal(typeof body.latencyMs, 'number');
    assert.equal(typeof body.model, 'string');

    // 3. Gemini total failure -> STILL returns HTTP 200 with safe fallback JSON contract (UI never crashes)
    (axios as any).post = async (url: string) => {
      if (url.includes(':embedContent')) {
        return { data: { embedding: { values: [0.1, 0.2] } } };
      }
      const err: any = new Error('Gateway Timeout');
      err.response = { status: 504 };
      throw err;
    };

    const fallbackCtx = createMockRes();
    await handler(
      {
        body: { message: 'Thông số UR3626 thế nào?', sessionId: 'sess-existing' },
        user: { id: 'admin-1', fullName: 'Quốc Anh' },
      } as any,
      fallbackCtx.res
    );

    assert.equal(fallbackCtx.result.statusCode, 200);
    const fb = fallbackCtx.result.body;
    assert.equal(fb.success, true);
    assert.equal(typeof fb.reply, 'string');
    assert.ok(fb.reply.length > 0);
    assert.equal(Array.isArray(fb.retrievedChunks), true);
    assert.equal(typeof fb.tokens.promptTokens, 'number');
    assert.equal(typeof fb.tokens.completionTokens, 'number');
    assert.equal(typeof fb.tokens.totalTokens, 'number');
    assert.equal(typeof fb.latencyMs, 'number');
    assert.equal(typeof fb.model, 'string');
  } finally {
    process.env.GEMINI_API_KEY = origKey;
    (axios as any).post = origAxiosPost;
    mockPrisma.aiBotConfig.findUnique = origFindConfig;
    mockPrisma.product.findMany = origProducts;
    mockPrisma.productCombo.findMany = origCombos;
    mockPrisma.$queryRawUnsafe = origQueryRaw;
  }
});

test('Step 4.2: PUT /api/ai-assistant/config invalidates promptBuilder config cache immediately', async () => {
  const putHandler = getRouteHandler(aiAssistantRouter, 'put', '/config');
  const origFind = mockPrisma.aiBotConfig.findUnique;
  const origUpsert = mockPrisma.aiBotConfig.upsert;

  let version = 1;
  mockPrisma.aiBotConfig.findUnique = async () => ({
    isEnabled: true,
    syncCatalog: true,
    hotline: '1900 63 84 63',
    workingHours: '08:00 - 18:00',
    address: '65 Đường 42-AP',
    systemPrompt: `PROMPT_V${version}`,
    knowledgeText: 'KNOWLEDGE',
    faqs: [],
  });
  mockPrisma.aiBotConfig.upsert = async () => {
    version = 2;
    return { id: 'default', systemPrompt: 'PROMPT_V2' };
  };

  try {
    invalidateAgentConfigCache();
    const before = await loadAgentConfig();
    assert.equal(before.systemPrompt, 'PROMPT_V1');

    const ctx = createMockRes();
    await putHandler(
      {
        body: { systemPrompt: 'PROMPT_V2', knowledgeText: 'KNOWLEDGE', isEnabled: true, syncCatalog: true },
        user: { id: 'admin-1', fullName: 'Admin' },
      } as any,
      ctx.res
    );

    assert.equal(ctx.result.body.success, true);
    const after = await loadAgentConfig();
    assert.equal(after.systemPrompt, 'PROMPT_V2');
  } finally {
    mockPrisma.aiBotConfig.findUnique = origFind;
    mockPrisma.aiBotConfig.upsert = origUpsert;
  }
});

test('Step 4.3: Per-Sender Mutex runs same-sender tasks sequentially, recovers from errors, cleans up Map, and allows concurrent different senders', async () => {
  const orderSameSender: number[] = [];

  const t1 = enqueueSenderTask('sender-mutex-1', async () => {
    await new Promise((r) => setTimeout(r, 40));
    orderSameSender.push(1);
  });
  const t2 = enqueueSenderTask('sender-mutex-1', async () => {
    orderSameSender.push(2);
    throw new Error('Simulated crash in task 2');
  });
  const t3 = enqueueSenderTask('sender-mutex-1', async () => {
    orderSameSender.push(3);
  });

  // Different sender runs concurrently and finishes before sender-mutex-1's 40ms task
  let concurrentFinishedFirst = false;
  const tOther = enqueueSenderTask('sender-mutex-2', async () => {
    await new Promise((r) => setTimeout(r, 5));
    if (orderSameSender.length === 0) {
      concurrentFinishedFirst = true;
    }
  });

  const results = await Promise.allSettled([t1, t2, t3, tOther]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[2].status, 'fulfilled');
  assert.equal(results[3].status, 'fulfilled');

  assert.deepEqual(orderSameSender, [1, 2, 3]);
  assert.equal(concurrentFinishedFirst, true);
  assert.equal(getActiveSenderLockCount(), 0, 'senderLocks Map must be completely empty after queues drain');
});

test('Step 4.4: enqueueFacebookMessage immediate=true flushes pending debounced buffer cleanly with no double-send', async () => {
  const origFbToken = process.env.FB_PAGE_ACCESS_TOKEN;
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origAxiosPost = axios.post;

  process.env.FB_PAGE_ACCESS_TOKEN = 'fake-fb-token';
  process.env.GEMINI_API_KEY = 'fake-gemini-key';
  invalidateAgentConfigCache();

  const sentReplies: string[] = [];
  let geminiSeenText = '';

  (axios as any).post = async (url: string, body: any) => {
    if (url.includes('graph.facebook.com')) {
      if (body?.message?.text) {
        sentReplies.push(body.message.text);
      }
      return { data: { message_id: 'mid.1' } };
    }
    if (url.includes('generativelanguage.googleapis.com')) {
      const contents = body?.contents || [];
      geminiSeenText = contents[contents.length - 1]?.parts?.[0]?.text || '';
      return {
        data: {
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Dạ chào anh, em đã nhận thông tin!' }] } }],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 10, totalTokenCount: 30 },
        },
      };
    }
    return { data: {} };
  };

  try {
    enqueueFacebookMessage('sender-debounce-1', 'Xin chào shop', [], false);
    enqueueFacebookMessage('sender-debounce-1', 'Cho hỏi giá UR3626', [], true);

    // Wait a brief moment for the queued Promise task to finish
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(sentReplies.length, 1);
    assert.ok(geminiSeenText.includes('Xin chào shop'));
    assert.ok(geminiSeenText.includes('Cho hỏi giá UR3626'));
    assert.equal(getActiveSenderLockCount(), 0);
  } finally {
    process.env.FB_PAGE_ACCESS_TOKEN = origFbToken;
    process.env.GEMINI_API_KEY = origGeminiKey;
    (axios as any).post = origAxiosPost;
    clearFacebookBotRuntimeStateForTests();
  }
});

test('Step 4.5: Facebook Click-to-Messenger Ad referral enriches post caption (e.g. W6412 GOLD) when customer only clicks generic question', async () => {
  const origFbToken = process.env.FB_PAGE_ACCESS_TOKEN;
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origAxiosPost = axios.post;
  const origShopProducts = (mockPrisma as any).shopProduct;

  process.env.FB_PAGE_ACCESS_TOKEN = 'fake-fb-token';
  process.env.GEMINI_API_KEY = 'fake-gemini-key';
  clearFacebookBotRuntimeStateForTests();
  invalidateAgentConfigCache();

  let queriedCatalogWhere = '';
  (mockPrisma as any).shopProduct = {
    findMany: async (args: any) => {
      queriedCatalogWhere = JSON.stringify(args?.where || '');
      return [
        {
          name: 'Máy lọc nước nóng lạnh treo tường Truliva W6412 GOLD',
          sku: 'W6412-GOLD',
          category: 'MAY_LOC_NUOC',
          price: 15900000,
          originalPrice: 22500000,
          warrantyMonths: 12,
          shortDesc: 'Nóng lạnh 15-98 độ treo tường',
        },
      ];
    },
  };

  let geminiSeenText = '';
  (axios as any).post = async (url: string, body: any) => {
    if (url.includes('generativelanguage.googleapis.com') && !url.includes(':embedContent')) {
      const contents = body?.contents || [];
      geminiSeenText = contents[contents.length - 1]?.parts?.[0]?.text || '';
      return {
        data: {
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: 'Dạ mẫu Truliva W6412 GOLD giá ưu đãi 15.900.000 đ ạ.' }] },
            },
          ],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 15, totalTokenCount: 65 },
        },
      };
    }
    return { data: { message_id: 'mid.ad.1' } };
  };

  const fakeHttpGet = (async (url: string) => {
    if (url.includes('718830657986126_122198591090974344')) {
      return {
        data: {
          message:
            'NƯỚC NÓNG – LẠNH CHỈ MỘT CHẠM!\nKhám phá TRULIVA W6412 GOLD – Máy lọc nước nóng lạnh treo tường thông minh.',
        },
      };
    }
    throw new Error('Unexpected GET: ' + url);
  }) as any;

  try {
    const referral = extractFacebookReferral({
      referral: {
        ad_id: '120252420491710122',
        source: 'ADS',
        ads_context_data: {
          ad_title: 'NƯỚC NÓNG – LẠNH CHỈ MỘT CHẠM, TẬN HƯỞNG TIỆN NGHI MỖI...',
          post_id: '718830657986126_122198591090974344',
        },
      },
    });
    assert.ok(referral);
    assert.equal(referral?.adId, '120252420491710122');

    rememberFacebookAdReferral('psid-lynh-tran', referral);
    await processFacebookMessageWithAI(
      'psid-lynh-tran',
      'Tôi muốn tư vấn trực tiếp về sản phẩm ?',
      [],
      { httpGet: fakeHttpGet }
    );

    assert.ok(geminiSeenText.includes('TRULIVA W6412 GOLD'));
    assert.ok(geminiSeenText.includes('Tôi muốn tư vấn trực tiếp về sản phẩm ?'));
    assert.ok(queriedCatalogWhere.includes('W6412'), 'Catalog lookup must automatically target W6412 from ad post');

    // Kiểm tra trích xuất thẻ sản phẩm từ attachment template
    const cardCtx = extractFacebookAttachmentContext([
      {
        type: 'template',
        payload: {
          elements: [
            {
              title: '[Quà tặng đến 2 Triệu | Lắp đặt 0Đ] Máy lọc nước nóng âm tủ bếp Truliva Eco 600G Hot',
              subtitle: '12.900.000 đ',
            },
          ],
        },
      },
    ]);
    assert.equal(cardCtx.cardDescriptions.length, 1);
    assert.ok(cardCtx.cardDescriptions[0].includes('Truliva Eco 600G Hot'));
  } finally {
    process.env.FB_PAGE_ACCESS_TOKEN = origFbToken;
    process.env.GEMINI_API_KEY = origGeminiKey;
    (axios as any).post = origAxiosPost;
    (mockPrisma as any).shopProduct = origShopProducts;
    clearFacebookBotRuntimeStateForTests();
  }
});

test('Step 4.6: Human Sales Handover distinguishes real Sales reply from Meta Auto-Welcome and AI Bot own echo', async () => {
  const origFbToken = process.env.FB_PAGE_ACCESS_TOKEN;
  const origAxiosPost = axios.post;
  process.env.FB_PAGE_ACCESS_TOKEN = 'fake-fb-token';
  clearFacebookBotRuntimeStateForTests();

  (axios as any).post = async () => ({ data: { message_id: 'mid.bot.own.99' } });

  try {
    // 1. Tin auto-reply rập khuôn của Meta Ads KHÔNG làm pause AI Bot
    const pausedByAuto = handleFacebookPageEcho({
      recipientId: 'cust-handover-1',
      mid: 'mid.meta.auto.1',
      text: 'Mình để lại số điện thoại em liên hệ tư vấn rõ hơn, phù hợp tài chính và nhu cầu cho gia đình mình và các chương trình khuyến mãi mới nhất.',
    });
    assert.equal(pausedByAuto, false);
    assert.equal(isPausedForHumanSales('cust-handover-1'), false);

    // 2. Nhân viên Sales thật nhảy vào gõ trả lời -> pause AI Bot ngay lập tức
    const pausedByHuman = handleFacebookPageEcho({
      recipientId: 'cust-handover-1',
      mid: 'mid.human.hue.1',
      text: 'Dạ mẫu W6412 GOLD bên em giao lắp tận nhà miễn phí cho chị nha',
    });
    assert.equal(pausedByHuman, true);
    assert.equal(isPausedForHumanSales('cust-handover-1'), true);
  } finally {
    process.env.FB_PAGE_ACCESS_TOKEN = origFbToken;
    (axios as any).post = origAxiosPost;
    clearFacebookBotRuntimeStateForTests();
  }
});

test('Step 4.7: Pancake Poller reads ad_click & product cards, bypasses 1-second Meta auto-reply, and yields to human Sales admin_name', () => {
  const pageId = '718830657986126';
  const startedAt = Date.parse('2026-12-08T03:40:00Z');

  const lynhMessages = [
    {
      id: 'ad-1',
      from: { id: pageId },
      inserted_at: '2026-12-08T03:47:36.000000',
      original_message: '',
      attachments: [
        {
          type: 'ad_click',
          ad_id: '120252420491710122',
          post_attachments: [
            {
              description:
                'NƯỚC NÓNG – LẠNH CHỈ MỘT CHẠM!\nKhám phá TRULIVA W6412 GOLD – Máy lọc nước nóng lạnh treo tường thông minh.',
              url: 'https://content.pancake.vn/2-2611/2026/11/26/ad.jpg',
            },
          ],
        },
      ],
    },
    {
      id: 'm-welcome',
      from: { id: pageId },
      inserted_at: '2026-12-08T03:47:39.000000',
      original_message: 'Chào Lynh Tran, bạn đang tìm máy lọc nước cho gia đình? Nhắn cho shop nhé ạ!',
    },
    {
      id: 'm-cust-1',
      from: { id: '41862823259983653' },
      inserted_at: '2026-12-08T03:47:41.000000',
      original_message: 'Tôi muốn tư vấn trực tiếp về sản phẩm ?',
    },
    {
      id: 'm-auto-after',
      from: { id: pageId },
      inserted_at: '2026-12-08T03:47:42.000000',
      original_message:
        'Mình để lại số điện thoại em liên hệ tư vấn rõ hơn, phù hợp tài chính và nhu cầu cho gia đình mình và các chương trình khuyến mãi mới nhất.',
    },
  ];

  // Câu auto-reply 1s sau của Meta Ads KHÔNG chặn mất câu hỏi của khách
  const pending = pickPendingCustomerMessages(lynhMessages, pageId, startedAt);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].original_message, 'Tôi muốn tư vấn trực tiếp về sản phẩm ?');

  const ctx = extractPancakeAdAndCardContext(lynhMessages, pending);
  assert.ok(ctx.adContextText.includes('TRULIVA W6412 GOLD'));
  assert.equal(ctx.adImageUrl, 'https://content.pancake.vn/2-2611/2026/11/26/ad.jpg');
  assert.equal(
    hasRecentHumanSalesTakeover(lynhMessages, pageId, Date.parse('2026-12-08T03:50:00Z')),
    false
  );

  // Khi Huệ Huỳnh (Sales thật) trả lời vào hội thoại -> Poller phát hiện và tự động nhường quyền
  const withHumanSales = [
    ...lynhMessages,
    {
      id: 'm-human-1',
      from: { id: pageId, admin_name: 'Huệ Huỳnh' },
      inserted_at: '2026-12-08T03:49:00.000000',
      original_message: 'Dạ mẫu W6412 GOLD bên em đang giảm còn 15tr900 ạ',
    },
  ];
  assert.equal(
    hasRecentHumanSalesTakeover(withHumanSales, pageId, Date.parse('2026-12-08T03:50:00Z')),
    true
  );
});

test('Step 4.8: Comment-to-Inbox Private Reply ("Truliva xin chào anh/chị," + Reels link) does NOT pause AI and enriches Reels caption', async () => {
  const origFbToken = process.env.FB_PAGE_ACCESS_TOKEN;
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origAxiosPost = axios.post;
  process.env.FB_PAGE_ACCESS_TOKEN = 'fake-fb-token';
  process.env.GEMINI_API_KEY = 'fake-gemini-key';
  clearFacebookBotRuntimeStateForTests();
  invalidateAgentConfigCache();

  let geminiSeenText = '';
  (axios as any).post = async (url: string, body: any) => {
    if (url.includes('generativelanguage.googleapis.com') && !url.includes(':embedContent')) {
      const contents = body?.contents || [];
      geminiSeenText = contents[contents.length - 1]?.parts?.[0]?.text || '';
      return {
        data: {
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: 'Dạ mẫu Truliva UR61096H giá ưu đãi 17.175.000 đ ạ.' }] },
            },
          ],
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 15, totalTokenCount: 55 },
        },
      };
    }
    return { data: { message_id: 'mid.comment.reply.1' } };
  };

  const fakeHttpGet = (async (url: string) => {
    if (url.includes('4857794381119776')) {
      return {
        data: {
          description: 'Review máy lọc nước nóng âm tủ Truliva UR61096H vòi điện tử cực gọn!',
        },
      };
    }
    throw new Error('Unexpected GET: ' + url);
  }) as any;

  try {
    // 1. Echo câu Private Reply tự động "Truliva xin chào anh/chị," -> KHÔNG pause AI Bot
    const p1 = handleFacebookPageEcho({
      recipientId: 'cust-comment-1',
      mid: 'mid.priv.1',
      text: 'Truliva xin chào anh/chị,',
    });
    assert.equal(p1, false);
    assert.equal(isPausedForHumanSales('cust-comment-1'), false);

    // 2. Echo dòng thông báo hệ thống có link Reels -> KHÔNG pause AI Bot, đồng thời lưu reel_id làm ngữ cảnh
    const p2 = handleFacebookPageEcho({
      recipientId: 'cust-comment-1',
      mid: 'mid.priv.2',
      text: 'Bạn đang phản hồi bình luận của người dùng về bài viết trên Trang của mình. Xem bình luận.(https://facebook.com/reel/4857794381119776/?comment_id=1828943271718593)',
    });
    assert.equal(p2, false);
    assert.equal(isPausedForHumanSales('cust-comment-1'), false);

    // 3. Khách nhắn "Xin giá sp" -> AI tự động đọc được caption Reels chứa UR61096H
    await processFacebookMessageWithAI('cust-comment-1', 'Xin giá sp', [], { httpGet: fakeHttpGet });
    assert.ok(geminiSeenText.includes('UR61096H'), 'AI must receive Reels caption model code');
    assert.ok(geminiSeenText.includes('Xin giá sp'));
  } finally {
    process.env.FB_PAGE_ACCESS_TOKEN = origFbToken;
    process.env.GEMINI_API_KEY = origGeminiKey;
    (axios as any).post = origAxiosPost;
    clearFacebookBotRuntimeStateForTests();
  }
});
