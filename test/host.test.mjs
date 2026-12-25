import assert from 'node:assert/strict'
import * as plugin from '../index.js'

const handlers = new Map()
const effects = []
const registeredScopes = []
let projection

const makeAgent = (id) => {
  const tools = new Map()
  const appended = []
  return {
    id,
    appended,
    tools,
    ctx: {
      tools: {
        register(tool) {
          assert.equal(tools.has(tool.name), false, 'duplicate registration must throw')
          tools.set(tool.name, tool)
          registeredScopes.push(id)
          return () => tools.delete(tool.name)
        },
      },
    },
    session: { append(type, data) { appended.push([type, data]) } },
  }
}

const ctx = {
  logger: { info() {}, warn(...a) { console.error('WARN', ...a) } },
  sessionProjections: { async register(def) { projection = def } },
  agents: { list: () => [makeAgent('a-live')] },
  tools: { register() { throw new Error('root tool registration should not be used') } },
  on(event, fn) { handlers.set(event, fn); return () => {} },
  effect(fn) {
    const stop = fn()
    effects.push(stop)
    return () => { if (typeof stop === 'function') stop() }
  },
}

await plugin.apply(ctx)
assert.ok(projection, 'projection registered')
assert.equal(projection.key, 'todosProgress')
assert.equal(projection.init(), null)
assert.equal(projection.apply(null, { type: 'other' }), null)
const legacy = projection.apply(null, {
  type: 'todo/write',
  data: { todos: [
    { content: 'old done', status: 'completed' },
    { content: 'old active', status: 'in_progress' },
    { content: 'old round up', status: 'in_progress', progress: 43 },
    { content: 'old round down', status: 'pending', progress: 12 },
    { content: 'bad', status: 'whatever', progress: 120 },
  ] },
})
assert.deepEqual(legacy, [
  { content: 'old done', status: 'completed', progress: 100 },
  { content: 'old active', status: 'in_progress', progress: 0 },
  { content: 'old round up', status: 'in_progress', progress: 45 },
  { content: 'old round down', status: 'pending', progress: 10 },
  { content: 'bad', status: 'pending', progress: 100 },
])
assert.deepEqual(projection.wire.view(legacy), legacy)
assert.equal(projection.apply(legacy, { type: 'turn/start' }), null)
assert.throws(() => projection.stateSchema.parse('x'), /array or null/)

const live = ctx.agents.list()[0]
// replace list so we can inspect the same live agent
ctx.agents.list = () => []

const events = []
handlers.get('agent/created')({ agent: live })
const tool = live.tools.get('todo_write')
assert.ok(tool, 'todo_write mounted on live agent')
const progressSchema = tool.parameters.properties.todos.items.properties.progress
const stepValues = Array.from({ length: 21 }, (_, index) => index * 5)
assert.deepEqual(progressSchema.enum, stepValues)
assert.match(tool.description, /5-point steps only/)
assert.deepEqual(tool.output.schema.properties.todos.items.properties.progress.enum, stepValues)

const ok = await tool.execute({
  todos: [
    { content: '  read inputs  ', status: 'completed', progress: 90 },
    { content: 'analyze', status: 'in_progress', progress: 65 },
    { content: 'wait', status: 'pending', progress: 0 },
  ],
}, { agent: live })
assert.deepEqual(ok.counts, { pending: 1, inProgress: 1, completed: 1 })
assert.equal(ok.todos[0].content, 'read inputs')
assert.equal(ok.todos[0].progress, 100)
assert.equal(ok.todos[1].progress, 65)
assert.deepEqual(live.appended, [['todo/write', { todos: ok.todos }]])
assert.equal(ok.todos.length, 3)
for (const args of [
  {},
  { todos: 'no' },
  { todos: [null] },
  { todos: [{ content: 'x', status: 'in_progress' }] },
  { todos: [{ content: ' ', status: 'pending', progress: 0 }] },
  { todos: [{ content: 'x', status: 'bad', progress: 0 }] },
  { todos: [{ content: 'x', status: 'pending', progress: NaN }] },
  { todos: [{ content: 'x', status: 'in_progress', progress: 43 }] },
  { todos: [{ content: 'x', status: 'in_progress', progress: 66.6 }] },
  { todos: [{ content: 'x', status: 'in_progress', progress: -5 }] },
  { todos: [{ content: 'x', status: 'in_progress', progress: 105 }] },
  { todos: [{ content: 'x', status: 'pending', progress: 0, extra: 1 }] },
  { todos: [{ content: 'x', status: 'pending', progress: 0 }, { content: ' x ', status: 'pending', progress: 0 }] },
]) {
  assert.throws(() => { tool.execute(args, { agent: live }) }, /invalid arguments/)
}
assert.throws(
  () => { tool.execute({ todos: [{ content: 'x', status: 'in_progress', progress: 43 }] }, { agent: live }) },
  /multiple of 5/,
)

// fresh agent gets mounted, disposed removes
const fresh = makeAgent('a-new')
handlers.get('agent/created')({ agent: fresh })
assert.ok(fresh.tools.has('todo_write'))
// an agent without a tools scope is ignored
handlers.get('agent/created')({ agent: { id: 'no-tools', ctx: {}, session: {} } })
handlers.get('agent/disposed')({ agent: fresh })
assert.equal(fresh.tools.has('todo_write'), false)

// Hot reload: the incoming copy can collide with the outgoing registration for
// a moment. It must retry after teardown rather than staying unmounted.
const retryAgent = makeAgent('a-retry')
const registerOnRetryAgent = retryAgent.ctx.tools.register
let registerAttempts = 0
retryAgent.ctx.tools.register = (definition) => {
  registerAttempts += 1
  if (registerAttempts === 1) throw new Error('duplicate tool todo_write during reload')
  return registerOnRetryAgent(definition)
}
handlers.get('agent/created')({ agent: retryAgent })
assert.equal(registerAttempts, 1)
assert.equal(retryAgent.tools.has('todo_write'), false)
await new Promise((resolve) => setTimeout(resolve, 80))
assert.equal(registerAttempts, 2)
assert.ok(retryAgent.tools.has('todo_write'), 'todo_write should mount after reload teardown')
handlers.get('agent/disposed')({ agent: retryAgent })
assert.equal(retryAgent.tools.has('todo_write'), false)

const render = tool.output.render({}, ok)
assert.match(render[0].text, /1 pending, 1 in progress, 1 completed/)
assert.deepEqual(tool.presentCall({ todos: ok.todos }).rawInput, ok.todos)

// cleanup
for (const stop of effects.reverse()) {
  if (typeof stop === 'function') stop()
}
assert.equal(live.tools.has('todo_write'), false)
console.log('HOST_OK')
