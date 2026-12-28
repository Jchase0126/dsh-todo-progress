import assert from 'node:assert/strict'
import * as plugin from '../index.js'

const handlers = new Map()
const effects = []
const registeredScopes = []
let projection
let projectionHandle

const makeLogHarness = (initial = []) => {
  let seq = initial.at(-1)?.seq ?? 0
  let readEventsCalls = 0
  const log = [...initial]
  const session = {
    readEvents() {
      readEventsCalls += 1
      // DSH 0.4 exposes asynchronous history reads; snapshotEvents is deprecated.
      return Promise.resolve([...log])
    },
    snapshotEvents() {
      throw new Error('deprecated snapshotEvents must not be called')
    },
    append(type, data) {
      const event = { type, seq: ++seq, time: Date.now(), data }
      log.push(event)
      const listener = handlers.get('session/event')
      if (typeof listener === 'function') listener(session, event)
    },
  }
  return {
    session,
    log,
    get readEventsCalls() {
      return readEventsCalls
    },
    emit(event) {
      const committed = { seq: ++seq, time: Date.now(), ...event }
      log.push(committed)
      const listener = handlers.get('session/event')
      if (typeof listener === 'function') listener(session, committed)
      return committed
    },
  }
}

const staleHarness = makeLogHarness([
  { type: 'turn/start', seq: 1, data: { turn: 1 } },
  { type: 'step/start', seq: 2, data: { step: 1 } },
  {
    type: 'todo/write',
    seq: 3,
    data: {
      todos: [
        { content: 'stale active work', status: 'in_progress', progress: 15 },
        { content: 'stale pending work', status: 'pending', progress: 0 },
      ],
    },
  },
  { type: 'tool/call', seq: 4, data: { name: 'ops_bash' } },
  { type: 'step/end', seq: 5, data: { step: 1 } },
  { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
])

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
  sessionProjections: {
    async register(def) {
      projection = def
      projectionHandle = {
        stateOf() { return undefined },
        async dispose() {},
      }
      return projectionHandle
    },
    stateOf() { throw new Error('deprecated service stateOf must not be used') },
  },
  agents: { list: () => [makeAgent('a-live')] },
  sessions: { list: () => [staleHarness.session] },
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
assert.ok(projectionHandle, 'projection handle returned by DSH 0.4 register')
assert.equal(projection.key, 'todosProgress')
assert.ok(staleHarness.readEventsCalls > 0, 'idle session is seeded through readEvents')
assert.equal(staleHarness.log.length, 7, 'idle stale session should be repaired on plugin load')
assert.equal(staleHarness.log[6].type, 'todo/write')
assert.deepEqual(
  staleHarness.log[6].data.todos.map(({ status, progress }) => [status, progress]),
  [['completed', 100], ['completed', 100]],
  'idle repair must close every leftover item at 100%',
)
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

// --- progress guard: reminder + automatic completion ----------------------
const postExecute = handlers.get('tools/post-execute')
const turnStopping = handlers.get('agent/turn-stopping')
const check = (cond, message) => { if (!cond) throw new Error(message) }

const staleSeed = [
  { type: 'turn/start', seq: 1, data: { turn: 1 } },
  { type: 'step/start', seq: 2, data: { step: 1 } },
  {
    type: 'todo/write',
    seq: 3,
    data: {
      todos: [
        { content: 'stale active work', status: 'in_progress', progress: 15 },
        { content: 'stale pending work', status: 'pending', progress: 0 },
      ],
    },
  },
  { type: 'tool/call', seq: 4, data: { name: 'ops_bash' } },
  { type: 'step/end', seq: 5, data: { step: 1 } },
  { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
]

// session/created fires before append is legal; asynchronous history seeding
// must heal the stale list once the announcement has settled.
const resumed = makeLogHarness(staleSeed)
handlers.get('session/created')(resumed.session)
check(resumed.log.length === 6, 'no append during session/created')
await new Promise((resolve) => setImmediate(resolve))
check(resumed.log.length === 7, 'async seeding should reconcile stale session')
assert.equal(resumed.log[6].type, 'todo/write')
assert.deepEqual(
  resumed.log[6].data.todos.map(({ status, progress }) => [status, progress]),
  [['completed', 100], ['completed', 100]],
)

// Reminder fires after the full tool batch, at the configured step threshold,
// and only once for that step.
const guard = makeLogHarness()
const emit = guard.emit
const guardAgent = makeAgent('a-guard')
guardAgent.session = guard.session
guardAgent.inbox = { nextStep: [] }
const existingContext = Object.freeze({ source: { kind: 'existing' }, content: 'keep me' })
emit({ type: 'turn/start', data: { turn: 7 } })
emit({ type: 'step/start', data: { step: 1 } })
emit({
  type: 'assistant/message',
  data: { message: { role: 'assistant', content: [{ type: 'tool-call', name: 'todo_write' }] } },
})
emit({
  type: 'todo/write',
  data: {
    todos: [
      { content: 'one', status: 'in_progress', progress: 15 },
      { content: 'two', status: 'pending', progress: 0 },
    ],
  },
})

// Step 2: three parallel tool calls, but only one step since todo_write → no reminder.
emit({ type: 'step/end', data: { step: 1 } })
emit({ type: 'step/start', data: { step: 2 } })
emit({
  type: 'assistant/message',
  data: {
    message: {
      role: 'assistant',
      content: [
        { type: 'tool-call', name: 'ops_bash' },
        { type: 'tool-call', name: 'ops_bash' },
        { type: 'tool-call', name: 'ops_bash' },
      ],
    },
  },
})
for (let i = 0; i < 3; i += 1) emit({ type: 'tool/call', data: { name: 'ops_bash' } })
const downstream = { kind: 'continue', additionalContexts: [existingContext] }
const passthrough = await postExecute({ name: 'ops_bash', agent: guardAgent }, null, async () => downstream)
check(passthrough === downstream, 'batch not finished yet should pass downstream through unchanged')

// Step 3: two more tool calls → second step since todo_write, reminder after batch.
emit({ type: 'step/end', data: { step: 2 } })
emit({ type: 'step/start', data: { step: 3 } })
emit({
  type: 'assistant/message',
  data: {
    message: {
      role: 'assistant',
      content: [
        { type: 'tool-call', name: 'ops_bash' },
        { type: 'tool-call', name: 'ops_read' },
      ],
    },
  },
})
for (let i = 0; i < 2; i += 1) emit({ type: 'tool/call', data: { name: 'ops_bash' } })
const beforeBatchDone = await postExecute({ name: 'ops_bash', agent: guardAgent }, null, async () => downstream)
check(beforeBatchDone === downstream, 'reminder must wait for the whole batch')
const reminded = await postExecute({ name: 'ops_read', agent: guardAgent }, null, async () => downstream)
check(reminded.additionalContexts.length === 2, 'existing + guard context')
assert.deepEqual(reminded.additionalContexts[1], existingContext)
const injected = reminded.additionalContexts[0]
assert.equal(injected.source.kind, 'todo-progress-reminder')
assert.equal(injected.source.form, 'notice')
check(injected.content[0].text.includes('0/2 completed'), 'reminder reports completed count')
check(injected.content[0].text.includes('[in_progress 15%] one'), 'reminder reports progress and task')
check(injected.content[0].text.includes('[pending 0%] two'), 'reminder lists pending task')
check(injected.content[0].text.includes('2 step(s) / 5 tool call(s) since the last todo_write'), 'reminder reports counters')

// Updating the todo clears the reminder counters, and a work-backed normal end
// auto-completes the remaining items through session.append.
emit({
  type: 'todo/write',
  data: {
    todos: [
      { content: 'one', status: 'completed', progress: 100 },
      { content: 'two', status: 'in_progress', progress: 45 },
    ],
  },
})
emit({ type: 'step/end', data: { step: 3 } })
const normalSignal = new AbortController().signal
await turnStopping({ agent: guardAgent, turn: 7, signal: normalSignal })
const closed = guard.log.at(-1)
assert.equal(closed.type, 'todo/write', 'normal completion after work should append todo/write')
assert.deepEqual(
  closed.data.todos.map(({ status, progress }) => [status, progress]),
  [['completed', 100], ['completed', 100]],
)
emit({ type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } })

// Auto-completion guards: aborted, steered, interactive, and no-work sessions
// must never get fabricated completed todos.
const abortedSeed = [
  { type: 'turn/start', seq: 1, data: { turn: 1 } },
  { type: 'step/start', seq: 2, data: { step: 1 } },
  { type: 'todo/write', seq: 3, data: { todos: [{ content: 'work', status: 'in_progress', progress: 20 }] } },
  { type: 'tool/call', seq: 4, data: { name: 'ops_bash' } },
  { type: 'step/end', seq: 5, data: { step: 1 } },
]
const aborted = makeLogHarness(abortedSeed)
const abortedAgent = { session: aborted.session, inbox: { nextStep: [] } }
const abortedSignal = new AbortController()
abortedSignal.abort()
await turnStopping({ agent: abortedAgent, turn: 1, signal: abortedSignal.signal })
check(aborted.log.length === 5, 'aborted turn must not auto-complete')
abortedAgent.inbox.nextStep = [{ id: 'steer' }]
await turnStopping({ agent: abortedAgent, turn: 1, signal: new AbortController().signal })
check(aborted.log.length === 5, 'steered turn must not auto-complete')

const interactive = makeLogHarness([
  { type: 'turn/start', seq: 1, data: { turn: 1 } },
  { type: 'step/start', seq: 2, data: { step: 1 } },
  { type: 'todo/write', seq: 3, data: { todos: [{ content: 'work', status: 'in_progress', progress: 20 }] } },
  {
    type: 'assistant/message',
    seq: 4,
    data: { message: { role: 'assistant', content: [{ type: 'tool-call', name: 'ask_user_question' }] } },
  },
  { type: 'tool/call', seq: 5, data: { name: 'ask_user_question' } },
  { type: 'step/end', seq: 6, data: { step: 1 } },
])
await turnStopping({
  agent: { session: interactive.session, inbox: { nextStep: [] } },
  turn: 1,
  signal: new AbortController().signal,
})
check(interactive.log.length === 6, 'interactive stop must not auto-complete')

const noWork = makeLogHarness([
  { type: 'turn/start', seq: 1, data: { turn: 1 } },
  { type: 'step/start', seq: 2, data: { step: 1 } },
  { type: 'todo/write', seq: 3, data: { todos: [{ content: 'plan only', status: 'pending', progress: 0 }] } },
  { type: 'step/end', seq: 4, data: { step: 1 } },
])
await turnStopping({
  agent: { session: noWork.session, inbox: { nextStep: [] } },
  turn: 1,
  signal: new AbortController().signal,
})
check(noWork.log.length === 4, 'plan-only/zero-work turn must not auto-complete')

// cleanup
for (const stop of effects.reverse()) {
  if (typeof stop === 'function') stop()
}
assert.equal(live.tools.has('todo_write'), false)
console.log('HOST_OK')
