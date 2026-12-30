// Reviewed native bid envelopes only; callers explicitly opt in. Searches,
// delivery and listing responses keep their own existing contracts.
// Preserve both layers; a 403 transport status is not itself a rate-limit code.
export function marketTaskBuyResponse(reply, { trader = false } = {}) {
  const numeric = n => Number.isSafeInteger(n) && n >= 100 && n <= 99999 ? n : null;
  const httpStatus = numeric(reply?.status), errorCode = numeric(reply?.error?.code);
  const code = trader ? errorCode ?? ([401,429].includes(httpStatus) ? httpStatus : null)
    : [401,429].includes(httpStatus) ? httpStatus : errorCode ?? httpStatus;
  const ids = reply?.data?.itemIds;
  const contradictory = ids != null && (!Array.isArray(ids) || ids.length > 0);
  const traderErrors = [401,426,429,458,461,470,473,478,494,512,521];
  const rejected = reply?.success === false && !contradictory
    && ([400,401,403,404,409,426,429,461,470,473,478].includes(httpStatus)
      || trader && errorCode !== null && traderErrors.includes(errorCode));
  // Enhancer Trader reads error.code, counts a failed auction once, and only
  // stops unconditionally for authentication/CAPTCHA. Its configurable error
  // count policy is applied by the scheduler, independently of the message.
  // Other buy flows retain the existing conservative policy below.
  if (trader) {
    let category = null, stop = null, errorName = null;
    if (httpStatus === 401 || code === 401) { category = 'authentication'; stop = 'authentication'; }
    else if (code === 458) { category = 'captcha'; stop = 'captcha'; }
    else if ([426,461,478].includes(code)) category = 'lost-bid';
    else if (code === 470) category = 'insufficient-funds';
    else if (code === 473) category = 'destination-full';
    else if ([429,512,521].includes(code)) category = 'rate-limit';
    else if (code === 494) category = 'market-locked';
    else if (httpStatus === 403 || code === 403) category = 'purchase-denied';
    if ([426,461,478].includes(code)) errorName = 'lostBidError';
    else if (code === 401) errorName = 'sessionExpiredError';
    else if (code === 458) errorName = 'captchaTriggeredError';
    else if ([429,512,521].includes(code)) errorName = 'tooManyRequestError';
    else if (code === 494) errorName = 'marketLockedError';
    else if (code === 470) errorName = 'popup.error.auctionInsufficientCoins';
    else if (code === 473) errorName = 'popup.error.item.DestinationFull';
    return { code, httpStatus, errorCode, category, errorName, stop, rejected, traderResponse: true };
  }
  let category = null, stop = null;
  if (httpStatus === 401 || errorCode === 401) { category = 'authentication'; stop = 'authentication'; }
  else if ([458,459].includes(errorCode)) { category = 'captcha'; stop = 'captcha'; }
  else if ([429,512,521,427,494].includes(httpStatus) || [429,512,521,427,494].includes(errorCode)
    || errorCode===null&&httpStatus===426) { category = 'throttle'; stop = 'throttle'; }
  else if (rejected && [426,461,478].includes(errorCode)) category = 'offer-rejected';
  else if (rejected && errorCode === 470) category = 'insufficient-funds';
  else if (rejected && errorCode === 473) category = 'destination-full';
  else if (httpStatus === 403 || errorCode === 403) { category = 'purchase-denied'; stop = 'manual'; }
  return { code, httpStatus, errorCode, category, stop, rejected };
}

// Exceptions are not receipts. Preserve their native error classification for
// stopping/counting, while the caller retains an unknown durable transaction.
export function marketTaskBuyError(error) {
  const reply = error?.response && typeof error.response === 'object' ? error.response : error;
  return marketTaskBuyResponse({ status: reply?.status ?? reply?.httpStatus,
    error: { code: reply?.error?.code ?? reply?.errorCode ?? reply?.code } }, { trader: true });
}
