import net from 'node:net'

const listen = net.Server.prototype.listen
net.Server.prototype.listen = function listenOnFreePort(_port, ...rest) {
  return listen.call(this, 0, ...rest)
}
