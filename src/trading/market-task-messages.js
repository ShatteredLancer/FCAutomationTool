export const marketTaskMessages = Object.freeze({
  MARKET_SEARCH_SNAPSHOT_UNAVAILABLE: '无法完整核对搜索前的仓库快照，已暂停该任务且未购买。请导出诊断并检查插件兼容性；不会反复搜索空转。',
  TASKS_SELL_SELECTION_INVALID: '自动出售需要明确的评分范围（1–99，最低不高于最高）和仓库范围。',
  MARKET_SELL_SCAN_UNAVAILABLE: '持仓扫描未完成或资料不完整；没有把缓存当成全部库存，请核对后重启。',
  MARKET_SELL_SELECTION_INVALID: '自动出售规则已变化，请重新打开任务核对。',
  MARKET_RECOVERY_ISOLATED: '旧交易已隔离：对应任务和卡片仍受保护。可单独解除全局暂停，再启动其他任务；请继续核对隔离记录。',
  MARKET_RECOVERY_CHANGED: '记录状态已变化，请刷新后重新核对。',
  MARKET_RECOVERY_INVALID: '记录不能隔离：发送后须至少等待一分钟，且必须保留完整证据。',
  MARKET_RECOVERY_ITEM_MISSING: '旧交易对应的精确卡片未在当前目标仓库找到，尚不能核对结果。原记录已保留；请导出诊断，不要重复购买或挂牌。',
  MARKET_BIDDING_UNAVAILABLE: '竞拍接口尚未通过当前版本核验，已停止；未发送新的出价。',
  MARKET_BID_RUNTIME_UNAVAILABLE: '无法核对竞拍状态，原出价记录保留。请更新插件后核对，不要重复购买。',
  MARKET_LISTING_STATE_UNCONFIRMED: 'The old listing is still unresolved. EA has not confirmed this exact card is unlisted, unsold and without bids. The local pause remains; this is not evidence of a current EA restriction.',
  MARKET_LIST_REJECTED: 'EA rejected this listing. The task is paused; review the price and item before explicitly starting again. No automatic retry.',
  MARKET_MOVE_REJECTED: 'EA rejected this transfer. The task is paused; check the item and available space before explicitly starting again.',
  MARKET_HOLD_ONLY: 'This task is set to Hold only. Change After buying to Auto list and start the task to sell its holdings.',
  MARKET_PURCHASE_DENIED: 'Purchase rejected; reason unverified. Trading paused. Export diagnostics for the EA error code.',
  MARKET_INSUFFICIENT_FUNDS: 'EA rejected the purchase: insufficient coins. Review your balance before restarting.',
  MARKET_DESTINATION_FULL: 'EA rejected the purchase: destination full. Clear space before restarting.',
  MARKET_PLAYER_DATA_UNAVAILABLE: 'EA 姓名资料尚未就绪，请进入 Web App 后重试。',
  MARKET_PLAYER_QUERY_INVALID: '请选择姓名列表中的球员，再读取具体版本。',
  MARKET_PLAYER_VERSIONS_INVALID: 'EA 版本资料未通过身份核验，未加入候选。',
  MARKET_PLAYER_BUSY: '上一位球员的版本仍在读取，请稍后再试。',
  TASKS_RATING_PRICES_INVALID: '请至少填完整一档当前评分范围内的可见价格；只买不挂牌无需卖价，金额须符合 EA 档位。',
  MARKET_RATING_PRICE_UNAVAILABLE: '此卡评分没有完整定价或评分事实缺失，已停止；不会沿用其他评分价格。',
  MARKET_SCHEDULE_INVALID: '请检查定时日期、时间和时区；结束必须晚于开始。',
  MARKET_SCHEDULE_TIME_AMBIGUOUS: '此时区的时间因夏令时不存在或出现两次，请换一个明确时间。',
  MARKET_SCHEDULE_WAIT: '等待预定买入／挂牌时间；没有提前搜索或交易。',
  MARKET_SCHEDULE_WINDOW_CLOSED: '买入时段已结束，不再发送购买；已购卡仍按计划挂牌。',
  MARKET_SCHEDULE_CLOCK_CHANGED: '系统时间发生明显变化，已暂停定时，请核对时间后继续。',
  MARKET_TRANSFER_FULL: 'Transfer List is full. Buying has stopped. Purchased cards are retained; listing follows the task rules.',
  MARKET_TRAFFIC_WAIT: '等待 FCAT 共用搜索／交易间隔；额度较长时请到市场交易页查看可恢复时间。',
  MARKET_TRAFFIC_STOPPED: 'FCAT market activity is globally paused. Check receipts and session, then clear the global pause.',
  MARKET_RESTART_TIME_LIMIT: 'Accumulated runtime has reached the limit. Edit the task limit before restarting; elapsed time is retained.',
  MARKET_SPEND_CAP: 'The cumulative purchase limit has been reached. Edit the task limit to continue; restarting does not reset spending.',
  MARKET_HOLDING_CAP: 'The task or global holding-cost limit prevents this purchase. Review holdings and limits before continuing.',
  MARKET_VERSION_CAP: 'The per-version holding limit has been reached. Review holdings or edit the task limit.',
  MARKET_TRAFFIC_INVALID: '共用市场用量记录未通过校验，原记录已保留。',
  MARKET_TRAFFIC_STORAGE_LIMIT: '共用市场记录达到容量限制，已停止请求并保留原记录。',
  MARKET_TRAFFIC_SAVE_UNVERIFIED: '市场用量保存未确认，已停止新增请求。',
  MARKET_BUSY: '另一个交易操作正在处理，请稍后再试。',
  MARKET_CATALOG_UNAVAILABLE: '已知球员目录尚未就绪，请载入俱乐部或 Gallery 卡池后重新启动任务。',
  MARKET_CATALOG_EMPTY: '本轮已知目录中没有满足条件的版本；这不代表全市场无货。',
  MARKET_CANDIDATE_CHANGED: '候选不再满足本轮筛选或排除条件，已阻止购买。',
  MARKET_CLUB_VERSIONS_OWNED: '所选版本已在 Club 中，未发送搜索或购买。',
  MARKET_USER_STOP: '已取消后续操作。', MARKET_STOPPED: '全局已暂停，请先核对回执，再解除暂停。',
  MARKET_REFERENCE_UNAVAILABLE: '所选来源没有有效报价；固定价格不依赖报价。',
  MARKET_PRICE_LIMIT: '价格不符合 EA 档位或允许范围，请修改任务价格。',
  MARKET_PRICE_INVALID: '价格无效，请检查百分比和固定价格。',
  MARKET_FUNDS_OR_CAPACITY: '可用金币或 Transfer／Unassigned 槽位不足。',
  MARKET_HOLDING_PROTECTED: '这张卡已锁定、在主阵容中，或被其他任务预留。',
  MARKET_HOLDING_UNAVAILABLE: '选中的实体已不在原位置，或当前不可出售。',
  MARKET_ITEM_OCCUPIED: '这张卡已有任务归属，不能重复使用。',
  MARKET_HANDOFF_INVALID: '请停止原任务，并在接收的持仓出售任务中选择这些实体；活跃挂牌和未决交易不能移交。',
  MARKET_TIME_LIMIT: '累计运行时间已到上限，或本轮等待超过计时许可；未发送新的交易。',
  MARKET_CLOCK_INVALID: '累计运行时间记录未通过校验，原记录已保留。',
  MARKET_RELIST_PAUSED: '仍有未售出卡：已暂停重挂、达到次数上限，或本次重挂被拒绝。持仓与成本保留。',
  MARKET_OTHER_SBC_PENDING: '另一个 SBC 保存或提交尚未结清，请到原页面核对。',
  MARKET_OTHER_PURCHASE_PENDING: '其他买卡流程有未决记录，请到原购买页面核对。',
  MARKET_OTHER_CONTRIBUTION_PENDING: '积分 SBC 贡献尚未确认，请先核对贡献结果。',
  MARKET_OTHER_INVESTMENT_PENDING: '原投资流程有未决交易，请展开原投资页面核对。',
  MARKET_OTHER_LISTING_PENDING: 'Gallery 挂牌正在处理，请先完成或核对该批次。',
  MARKET_OTHER_RELIST_ARMED: 'Gallery 的全部卡自动重挂仍启用，请先关闭，避免两个任务修改同一挂单。',
  MARKET_OTHER_RECORD_UNVERIFIED: '其他流程的记录未通过校验，已保留原记录，请导出诊断。',
  MARKET_PROTECTION_UNVERIFIED: '锁卡或完整主阵容尚未就绪，请打开主阵容后重试。',
  MARKET_RUNTIME_UNVERIFIED: 'EA 原生交易接口尚未通过校验，请导出诊断。',
  MARKET_READ_UNCONFIRMED: 'EA 读取未确认，请稍后核对，不会重复发送买卖。',
  MARKET_SESSION_UNVERIFIED: '会话、余额或市场权限尚未确认。',
  MARKET_RECOVERY_REQUIRED: '有未决交易，请先点击“核对交易回执”。',
  MARKET_RESPONSE_UNCONFIRMED: '交易回执未知，请核对，不会重复买卖。',
  MARKET_TASK_SELECTION_INVALID: 'This task cannot start in its current state. Use Restart for a stopped task; unresolved receipts must be checked first.',
  MARKET_AUTHENTICATION: 'EA 会话已失效，请重新登录。',
  MARKET_THROTTLED: 'EA 返回市场限制，已暂停所有任务。',
  MARKET_CAPTCHA: 'EA 要求验证，已暂停所有任务。',
  MARKET_PROVIDER_FAILED: '执行未完成，请检查诊断记录。',
});

export function marketTaskPurchaseFeedback(row) {
  const result = row?.lastPurchase;
  if (!result) return '';
  const label = result.kind === 'bid' ? '出价' : '买卡';
  const code = Number.isSafeInteger(result.errorCode) ? `（EA ${result.errorCode}）` : '';
  if (result.status === 'confirmed') return result.kind === 'bid' ? '最近出价：EA 已接受，尚未确认赢得' : '最近买卡：已确认成交';
  if (result.status === 'not-sent') return `最近${label}：请求未发送`;
  if (result.status !== 'rejected') return `最近${label}：回执待核对${code}`;
  const descriptions = { 'lost-bid': '竞购失败 lostBidError', authentication: '会话失效', captcha: '需要验证',
    'rate-limit': '请求过多', 'market-locked': '市场锁定', 'insufficient-funds': '金币不足',
    'destination-full': '目标仓库已满', 'purchase-denied': 'EA 拒绝，具体原因未知' };
  return `最近${label}：${descriptions[result.category] ?? 'EA 拒绝'}${code} · 本轮失败 ${row.purchaseFailures ?? 0} 次`;
}

export function marketTaskFailureReason(error) {
  const code = error?.message ?? '';
  if (/^(MARKET|TASKS)_[A-Z_]+$/.test(code)) return code;
  if (/^FC27_.*PROTECTION/.test(code)) return 'MARKET_PROTECTION_UNVERIFIED';
  if (/^FC27_.*(METHOD|RUNTIME|FINGERPRINT)/.test(code)) return 'MARKET_RUNTIME_UNVERIFIED';
  if (/^FC27_.*(JOURNAL|RECORD|RECOVERY|RESERVATION|ARCHIVE)/.test(code)) return 'MARKET_OTHER_RECORD_UNVERIFIED';
  return 'MARKET_PROVIDER_FAILED';
}
