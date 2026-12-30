import { it, expect } from 'vitest';
import { marketTaskBuyResponse } from '../../src/trading/market-task-buy-response.js';

it.each([426,461,478])('keeps a definite bid rejection %s separate from outer 403', code => {
  expect(marketTaskBuyResponse({ success:false,status:403,error:{code},data:{itemIds:[]} },{trader:true}))
    .toMatchObject({code,errorCode:code,httpStatus:403,category:'lost-bid',errorName:'lostBidError',rejected:true,stop:null});
});
it.each([undefined,403,999])('keeps a definite but unexplained 403/%s refusal separate from throttling for Trader', code => {
  expect(marketTaskBuyResponse({success:false,status:403,error:{code}}))
    .toMatchObject({category:'purchase-denied',stop:'manual'});
  expect(marketTaskBuyResponse({success:false,status:403,error:{code}},{trader:true}))
    .toMatchObject({category:'purchase-denied',stop:null,rejected:true});
});
it.each([401,429])('preserves HTTP %s while retaining the business code for Trader', status => {
  expect(marketTaskBuyResponse({success:false,status,error:{code:461}}))
    .toMatchObject({code:status,httpStatus:status,errorCode:461,category:status===401?'authentication':'throttle',
      stop:status===401?'authentication':'throttle'});
  const trader=marketTaskBuyResponse({success:false,status,error:{code:461}},{trader:true});
  expect(trader).toMatchObject({code:461,httpStatus:status,errorCode:461,
    category:status===401?'authentication':'lost-bid',stop:status===401?'authentication':null});
});
it.each([[401,'authentication','sessionExpiredError'],[429,'rate-limit','tooManyRequestError']])('classifies outer HTTP %s when EA omitted an error code', (status,category,errorName) => {
 expect(marketTaskBuyResponse({success:false,status,error:undefined,data:{itemIds:[]}},{trader:true}))
  .toMatchObject({code:status,httpStatus:status,errorCode:null,category,errorName,rejected:true,stop:category==='authentication'?'authentication':null});
});
it.each([null,{itemIds:[1]},{itemIds:'bad'}])('does not treat contradictory or missing success evidence as permission to retry: %j', data => {
  const reply={success:false,status:403,error:{code:461},data};
  if(data===null)reply.success=undefined;
  expect(marketTaskBuyResponse(reply,{trader:true}).rejected).toBe(false);
});
it.each([[458,'captcha'],[459,'captcha'],[512,'throttle'],[521,'throttle'],[494,'throttle']])('keeps the existing non-Trader policy for business code %s', (code,stop) => {
  const result=marketTaskBuyResponse({success:false,status:403,error:{code}});
  expect(result.stop).toBe(stop);
});
it.each([[458,'captcha','captcha'],[459,'purchase-denied',null],[429,'rate-limit',null],[512,'rate-limit',null],
  [521,'rate-limit',null],[494,'market-locked',null],[470,'insufficient-funds',null],[473,'destination-full',null],
  [777,'purchase-denied',null]])('matches Enhancer Trader handling for code %s', (code,category,stop) => {
  const result=marketTaskBuyResponse({success:false,status:403,error:{code},data:{itemIds:[]}},{trader:true});
  expect(result).toMatchObject({code,errorCode:code,category,stop,rejected:true});
});
it.each([[470,'insufficient-funds'],[473,'destination-full']])('identifies operational rejection %s and follows the default continue policy', (code,category) => {
  expect(marketTaskBuyResponse({success:false,status:403,error:{code}})).toMatchObject({category,stop:null,rejected:true});
});
