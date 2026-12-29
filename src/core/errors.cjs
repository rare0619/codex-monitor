'use strict';
const tags = [
  ['断流超时', /stream.{0,25}(?:timeout|timed out)|idle timeout|deadline exceeded|超时/i],
  [
    '身份认证',
    /unauthori[sz]ed|\b401\b|invalid.*(?:key|token)|expired.*(?:token|session)|authentication/i,
  ],
  ['用量限制', /quota|usage.limit|rate.limit|\b429\b|额度/i],
  ['上下文过长', /context length|context.window|too many tokens|maximum context/i],
  ['权限限制', /permission|forbidden|\b403\b/i],
  ['服务异常', /\b50[0-9]\b|internal server|overloaded|server error/i],
  ['连接中断', /disconnect|network|stream|connection|reset by peer|unexpected eof/i],
  ['请求超时', /timeout|timed out/i],
];
function cleanError(error) {
  const s = String(typeof error === 'string' ? error : error?.message ?? '').trim();
  const category = tags.find(([, re]) => re.test(s))?.[0] || '其他错误';
  // Only keep a brief first-line failure description. Discard request bodies, identifiers and endpoints.
  let message = s
    .split(
      /[\r\n]|(?:request|trace|session)[_ -]?id\s*[:=]|(?:response |request )?body\s*[:=]|(?:headers?|cookie|authorization)\s*[:=]|\s*\{|\s*<html/i,
    )[0]
    .replace(/https?:\/\/\S+|(?:[a-z]:[\\/]|\\\\|\/(?:home|users|tmp|var)\/)\S*/gi, '[地址]')
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g, '[邮箱]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[IP]')
    .replace(/\b(?:bearer|api[_-]?key|token|password|secret)\s*[:= ]\s*\S+/gi, '[已隐藏]')
    .replace(/\b(?:sk-|sess-|eyJ)[A-Za-z0-9_.-]+|[A-Za-z0-9_+=/-]{18,}/gi, '[已隐藏]')
    .replace(/[\u0000-\u001f]/g, ' ')
    .slice(0, 240)
    .trim();
  if (!message || message === '[已隐藏]') message = '调用未正常结束，日志未提供可展示的详情。';
  return { category, message };
}
module.exports = { cleanError };
