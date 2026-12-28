/**
 * 面板路由的公共零件 —— 人格与记忆共用。
 */

export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > limit) {
        reject(new Error('请求体过大'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function isLoopback(address) {
  if (!address) return false
  return address === '::1'
    || address === 'localhost'
    || /^127\./.test(address)
    || /^::ffff:127\./i.test(address)
}

export function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

/** 面板只允许本机访问；返回 false 时已经写好 403。 */
export function guardLoopback(req, res) {
  const address = req.socket && req.socket.remoteAddress
  if (address && !isLoopback(address)) {
    sendJson(res, 403, { ok: false, error: 'loopback only' })
    return false
  }
  return true
}
