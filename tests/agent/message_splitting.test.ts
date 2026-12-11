import assert from 'assert';
import { sanitizeAgentOutput, splitAgentReplyIntoMessages } from '../../src/services/agent/outputFallback';
import {
  buildSystemInstruction,
  DEFAULT_SYSTEM_PROMPT,
  OFFICIAL_TRULIVA_ADDRESS,
  OFFICIAL_TRULIVA_HOTLINE,
  OFFICIAL_TRULIVA_WORKING_HOURS,
} from '../../src/services/agent/promptBuilder';
import {
  clearFacebookBotRuntimeStateForTests,
  handleFacebookPageEcho,
  isPausedForHumanSales,
  processFacebookCommentPrivateReply,
  sendFacebookReplies,
} from '../../src/services/facebookAiBot';

async function main() {
  // 1. Explicit ||| split
  const r1 = splitAgentReplyIntoMessages(
    'Dạ mẫu UR3626 giá ưu đãi 10.900.000 đ ạ. ||| Máy lọc RO không bình chứa gọn gàng, bảo hành 12 tháng. ||| Nhà mình khoảng mấy thành viên ạ?'
  );
  assert.deepStrictEqual(r1, [
    'Dạ mẫu UR3626 giá ưu đãi 10.900.000 đ ạ.',
    'Máy lọc RO không bình chứa gọn gàng, bảo hành 12 tháng.',
    'Nhà mình khoảng mấy thành viên ạ?',
  ]);

  // 2. Fallback 1-cục paragraph with price, URL, TP.HCM, trailing question
  const wall =
    'Dạ mẫu máy lọc nước âm tủ Delica UR5840 hiện đang có giá ưu đãi 14.900.000 đ (giá niêm yết 17.900.000 đ) tại TP.HCM và toàn quốc ạ. Máy lọc RO uống trực tiếp tại vòi, công suất 1.5L/phút, bảo hành chính hãng 24 tháng và kích hoạt tại https://trulivavietnam.com/warranty-activate nhé anh/chị. Bên em hỗ trợ kỹ thuật viên qua lắp đặt miễn phí tận nhà luôn ạ. Không biết nhà mình đã có sẵn tủ bếp chưa để em tư vấn chi tiết hơn ạ?';
  const r2 = splitAgentReplyIntoMessages(wall);
  assert.ok(r2.length >= 2 && r2.length <= 4, `Expected 2-4 bubbles, got ${r2.length}`);
  assert.ok(r2.some((b) => b.includes('14.900.000 đ')), 'Price must not be split');
  assert.ok(
    r2.some((b) => b.includes('https://trulivavietnam.com/warranty-activate')),
    'URL must not be split'
  );
  assert.ok(r2.some((b) => b.includes('TP.HCM')), 'TP.HCM must not be split');
  assert.strictEqual(
    r2[r2.length - 1],
    'Không biết nhà mình đã có sẵn tủ bếp chưa để em tư vấn chi tiết hơn ạ?'
  );

  // 3. Short single sentence stays 1 bubble
  const r3 = splitAgentReplyIntoMessages('Dạ vâng ạ, em cảm ơn anh/chị nhiều nhé!');
  assert.deepStrictEqual(r3, ['Dạ vâng ạ, em cảm ơn anh/chị nhiều nhé!']);

  // 4. Header ending with : stays merged with its list
  const r4 = splitAgentReplyIntoMessages(
    'Dạ máy UR3626 giá 10.900.000 đ ạ.\n\nĐiểm nổi bật:\n- Gọn gàng không bình chứa\n- Bảo hành 12 tháng\n\nNhà mình mấy thành viên ạ?'
  );
  assert.strictEqual(r4.length, 3);
  assert.ok(r4[1].startsWith('Điểm nổi bật:\n-'));

  // 5. Cap at 3 messages by default preserving closing question
  const r5 = splitAgentReplyIntoMessages(
    'Câu 1. ||| Câu 2. ||| Câu 3. ||| Câu 4. ||| Câu 5. ||| Nhà mình ở đâu ạ?'
  );
  assert.strictEqual(r5.length, 3);
  assert.strictEqual(r5[2], 'Nhà mình ở đâu ạ?');

  // 6. Prompt always includes MESSAGE_SPLITTING_PLAYBOOK even when DB prompt has SALES_CONVERSATIONAL_PLAYBOOK
  const sys = buildSystemInstruction({
    config: {
      isEnabled: true,
      syncCatalog: true,
      hotline: OFFICIAL_TRULIVA_HOTLINE,
      workingHours: OFFICIAL_TRULIVA_WORKING_HOURS,
      address: OFFICIAL_TRULIVA_ADDRESS,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      knowledgeText: '',
      faqs: [],
    },
    turnCount: 0,
    intent: 'PRODUCT_PRICE_SPEC',
  });
  assert.ok(sys.includes('QUY TẮC TÁCH TIN NHẮN TỰ NHIÊN NHƯ SALES THỰC THỤ'));

  // 7. sendFacebookReplies sends sequentially with typing + stops on human takeover
  clearFacebookBotRuntimeStateForTests();
  const sent: string[] = [];
  let typings = 0;
  let sleeps = 0;
  await sendFacebookReplies('u1', ['Tin 1', 'Tin 2', 'Tin 3'], {
    sendFn: async (_id, text) => {
      sent.push(text);
      if (sent.length === 2) {
        handleFacebookPageEcho({ recipientId: 'u1', text: 'Chào anh em là nhân viên Sales ạ' });
      }
      return true;
    },
    typingFn: async () => {
      typings++;
      return true;
    },
    sleepFn: async () => {
      sleeps++;
    },
  });
  assert.deepStrictEqual(sent, ['Tin 1', 'Tin 2']);
  assert.strictEqual(typings, 1);
  assert.strictEqual(sleeps, 1);
  clearFacebookBotRuntimeStateForTests();

  // 8. sanitizeAgentOutput strips markdown (**bold**, *italic*, `code`) so Messenger never shows *...*
  const cleanMd = sanitizeAgentOutput(
    'Dạ anh/chị tham khảo mẫu **Truliva Lavita CR-ZX5170** (giá *19.900.000 đ*, mã `CR-ZX5170`) nha ạ. ||| ### Bảo hành\n* Chính hãng 12 tháng',
    0
  );
  assert.ok(!cleanMd.includes('*') && !cleanMd.includes('`') && !cleanMd.includes('###'), `Markdown leaked: ${cleanMd}`);
  assert.ok(cleanMd.includes('Truliva Lavita CR-ZX5170'));

  // 9. Facebook comment Private Reply (Kiểu 2): self-loop guard, dedupe, post caption, Private Reply payload & echo protection
  clearFacebookBotRuntimeStateForTests();
  const prevToken = process.env.FB_PAGE_ACCESS_TOKEN;
  process.env.FB_PAGE_ACCESS_TOKEN = 'test_token_for_unit_test';
  try {
    // 9a. Ignore Page's own comment
    const selfOk = await processFacebookCommentPrivateReply({
      pageId: 'PAGE_1',
      commentId: 'C_SELF',
      commenterId: 'PAGE_1',
      message: 'Cảm ơn quý khách',
    });
    assert.strictEqual(selfOk, false);

    // 9b. Valid customer comment -> fetches caption, sends Private Reply to comment_id, and does NOT pause on own echo
    const postedPayloads: any[] = [];
    let capturedPromptMessage = '';
    const commentOk = await processFacebookCommentPrivateReply(
      {
        pageId: 'PAGE_1',
        commentId: 'C_1001',
        postId: 'POST_999',
        commenterId: 'USER_88',
        commenterName: 'Anh Minh',
        message: 'Giá bao nhiêu vậy shop?',
      },
      {
        httpGet: (async () => ({ data: { message: 'Máy lọc nước âm tủ Truliva UR3626 ưu đãi lớn!' } })) as any,
        httpPost: (async (_url: string, body: any) => {
          postedPayloads.push(body);
          return { data: { recipient_id: 'PSID_MINH', message_id: 'MID_PRIV_1' } };
        }) as any,
        runAgentFn: (async (input: any) => {
          capturedPromptMessage = input.message;
          return {
            reply: 'Dạ mẫu UR3626 đang có giá ưu đãi 10.900.000 đ ạ.',
            replies: ['Dạ mẫu UR3626 đang có giá ưu đãi 10.900.000 đ ạ.'],
            sessionId: null,
            retrievedChunks: [],
            tokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            latencyMs: 10,
            model: 'test',
            trace: {
              intent: 'PRODUCT_PRICE_SPEC',
              detectedModels: ['UR3626'],
              activeModels: ['UR3626'],
              toolResults: [],
              modelUsed: 'test',
              usedFallbackReply: false,
              totalLatencyMs: 10,
            },
          };
        }) as any,
      }
    );
    assert.strictEqual(commentOk, true);
    assert.ok(capturedPromptMessage.includes('UR3626'), 'Caption context must be injected');
    assert.ok(capturedPromptMessage.includes('Giá bao nhiêu vậy shop?'));
    assert.strictEqual(postedPayloads.length, 1);
    assert.deepStrictEqual(postedPayloads[0], {
      recipient: { comment_id: 'C_1001' },
      message: { text: 'Dạ mẫu UR3626 đang có giá ưu đãi 10.900.000 đ ạ.' },
    });

    // 9c. Duplicate webhook retry for C_1001 is ignored
    const dupOk = await processFacebookCommentPrivateReply({
      pageId: 'PAGE_1',
      commentId: 'C_1001',
      commenterId: 'USER_88',
      message: 'Giá bao nhiêu vậy shop?',
    });
    assert.strictEqual(dupOk, false);
    assert.strictEqual(postedPayloads.length, 1);

    // 9d. Immediate is_echo of our Private Reply must NOT pause bot for PSID_MINH
    const pausedByEcho = handleFacebookPageEcho({
      recipientId: 'PSID_MINH',
      mid: 'MID_PRIV_1',
      text: 'Dạ mẫu UR3626 đang có giá ưu đãi 10.900.000 đ ạ.',
    });
    assert.strictEqual(pausedByEcho, false);
    assert.strictEqual(isPausedForHumanSales('PSID_MINH'), false);
  } finally {
    if (prevToken === undefined) delete process.env.FB_PAGE_ACCESS_TOKEN;
    else process.env.FB_PAGE_ACCESS_TOKEN = prevToken;
    clearFacebookBotRuntimeStateForTests();
  }

  console.log('ALL_TESTS_PASSED', { r2Count: r2.length, r2 });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
