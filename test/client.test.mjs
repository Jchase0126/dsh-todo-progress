import assert from 'node:assert/strict'

let loaded
globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      loaded = definition
    },
  },
}

await import(new URL('../client.js', import.meta.url).href)
assert.ok(loaded, 'client module was not registered')
assert.equal(loaded.id, 'dsh-todo-progress')

const hooks = []
let hookIndex = 0
const ReactMock = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children: children.flat() }
  },
  useState(initial) {
    const index = hookIndex++
    if (!(index in hooks)) hooks[index] = { value: initial }
    const slot = hooks[index]
    return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
  },
}

const slots = []
const plugin = loaded.factory((id) => {
  if (id !== 'react') throw new Error(`unexpected runtime import: ${id}`)
  return ReactMock
})

assert.deepEqual(plugin.inject, ['slots'])
plugin.apply({
  slots: {
    inject(name, fn) { slots.push({ name, registration: fn() }) },
    register(options, component) { return { options, component } },
  },
})
assert.equal(slots.length, 1)
assert.equal(slots[0].name, 'conversation.input.dock')
assert.equal(slots[0].registration.options.id, 'todo')
assert.equal(slots[0].registration.options.priority, -1)
assert.equal(slots[0].registration.options.order, 0)
const TodoDock = slots[0].registration.component

const dict = {
  'todo.title': '任务',
  'todo.status.completed': '已完成',
  'todo.status.inProgress': '进行中',
  'todo.status.pending': '待处理',
  'todo.progress.done': ({ done }) => `${done} 已完成`,
  'todo.progress.active': ({ active }) => `${active} 进行中`,
  'todo.progress.pending': ({ pending }) => `${pending} 待处理`,
}
const t = (key, params) => typeof dict[key] === 'function' ? dict[key](params ?? {}) : dict[key] ?? key

const data = [
  { content: '核对现有接口', status: 'in_progress', progress: 42.6 },
  { content: '并行实现进度栏', status: 'completed', progress: 100 },
  { content: '运行离线测试', status: 'pending', progress: 0 },
  { content: '验证边界', status: 'pending', progress: 150 },
  { content: '整理报告', status: 'pending', progress: -5 },
]

function walk(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (Array.isArray(node)) { for (const child of node) walk(child, out); return out }
  if (typeof node !== 'object') return out
  if (typeof node.type === 'function') return walk(node.type(node.props), out)
  out.push(node)
  for (const child of node.children ?? []) walk(child, out)
  return out
}

function render(todos) {
  hookIndex = 0
  const root = TodoDock({ useProjection: (key) => key === 'todosProgress' ? todos : undefined, t })
  assert.equal(typeof root.type, 'function')
  return root.type(root.props)
}

let tree = render(data)
let nodes = walk(tree)
assert.equal(nodes.filter((n) => n.type === 'style').length, 1)
assert.match(nodes.find((n) => n.type === 'style').children[0], /\.dtp-track/)
const section = nodes.find((n) => n.type === 'section')
assert.equal(section.props['data-testid'], 'todo-panel')
assert.equal(section.props['data-todo-progress'], 'true')
const button = nodes.find((n) => n.type === 'button')
assert.equal(button.props['aria-expanded'], true)
assert.equal(nodes.filter((n) => n.props.role === 'progressbar').length, 5)

button.props.onClick()
tree = render(data)
nodes = walk(tree)
const collapsedButton = nodes.find((n) => n.type === 'button')
assert.equal(collapsedButton.props['aria-expanded'], false)
assert.equal(nodes.filter((n) => n.props.role === 'progressbar').length, 0)

collapsedButton.props.onClick()
tree = render(data)
nodes = walk(tree)
assert.equal(nodes.find((n) => n.type === 'button').props['aria-expanded'], true)
const bars = nodes.filter((n) => n.props.role === 'progressbar')
assert.equal(bars.length, 5)
assert.deepEqual(bars.map((bar) => bar.props['aria-valuenow']), [45, 100, 0, 100, 0])
assert.ok(bars.every((bar) => bar.props['aria-valuenow'] % 5 === 0), 'every bar value must use a 5% step')
assert.deepEqual(bars.map((bar) => bar.props['aria-valuetext']), ['45%', '100%', '0%', '100%', '0%'])
const fills = nodes.filter((n) => n.props.className === 'dtp-fill')
assert.deepEqual(fills.map((fill) => fill.props.style.width), ['45%', '100%', '0%', '100%', '0%'])
const items = nodes.filter((n) => n.type === 'li')
assert.deepEqual(items.map((item) => item.props['data-status']), ['in_progress', 'completed', 'pending', 'pending', 'pending'])
const percents = nodes.filter((n) => n.props.className === 'dtp-percent')
assert.deepEqual(percents.map((node) => node.children[0]), ['45%', '100%', '0%', '100%', '0%'])
const summary = nodes.find((n) => n.props.className === 'dtp-summary')
assert.equal(summary.children[0], '1 已完成\u2002·\u20021 进行中\u2002·\u20023 待处理')
const spinner = nodes.find((n) => n.props.className === 'dtp-spin')
assert.ok(spinner, 'in-progress task should render spinner')
const dots = nodes.filter((n) => n.props.className === 'dtp-dot')
assert.deepEqual(dots.map((dot) => dot.props['data-state']), ['done', 'idle', 'idle', 'idle'])

hooks.length = 0
tree = render([])
assert.equal(tree, null, 'empty todo list should hide panel')

console.log('CLIENT_OK')
