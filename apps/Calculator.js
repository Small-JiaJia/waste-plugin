import { parse } from 'acorn'
import plugin from '../../../lib/plugins/plugin.js'

function evaluate (node) {
  if (node.type === 'Literal' && typeof node.value === 'number') return node.value
  if (node.type === 'UnaryExpression' && ['+', '-'].includes(node.operator)) {
    const value = evaluate(node.argument)
    return node.operator === '-' ? -value : value
  }
  // A postfix marker keeps percentages bound to the preceding number or group.
  if (node.type === 'MemberExpression' && node.property.name === 'percent') {
    return evaluate(node.object) / 100
  }
  if (node.type === 'BinaryExpression') {
    const left = evaluate(node.left)
    const right = evaluate(node.right)
    switch (node.operator) {
      case '+': return left + right
      case '-': return left - right
      case '*': return left * right
      case '/':
        if (right === 0) throw new RangeError('除数不能为零')
        return left / right
    }
  }
  throw new SyntaxError()
}

export class calc extends plugin {
  constructor () {
    super({
      name: '计算器',
      dsc: '加减乘除计算器',
      event: 'message',
      priority: 1000,
      rule: [{ reg: /^(?=.{2,256}$)(?=.*\d)(?=.+[+\-*/x×÷%])[0-9.()（）+\-*/x×÷%]+$/, fnc: 'calc' }]
    })
  }

  async calc () {
    const expr = this.e.msg.replaceAll('（', '(').replaceAll('）', ')')
      .replace(/[×x]/g, '*').replaceAll('÷', '/').replaceAll('%', '[percent]')
    let reply
    try {
      const { body } = parse(expr, { ecmaVersion: 2020, sourceType: 'module', onComment: () => { throw new SyntaxError() } })
      if (body.length !== 1 || body[0].type !== 'ExpressionStatement') throw new SyntaxError()
      const value = evaluate(body[0].expression)
      if (!Number.isFinite(value)) throw new RangeError('计算结果超出范围')
      reply = `计算结果：${Number.isInteger(value) ? value : Number(value.toPrecision(15))}`
    } catch (err) {
      reply = err instanceof RangeError ? err.message : '算式格式错误，请检查数字、括号和运算符。'
    }
    await this.reply(reply)
    return true
  }
}
