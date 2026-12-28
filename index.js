/**
 * dsh-todo-progress - host half.
 *
 * Registers a progress-aware `todosProgress` session projection and shadows the
 * built-in `todo_write` tool in every live agent's tool scope. The original
 * `todo/write` session event is still the source of truth; each entry simply
 * carries an additional `progress` percentage that the web client renders.
 *
 * The host half also keeps progress from sticking:
 * 1. A compact reminder is injected through `tools/post-execute` when the model
 *    goes several steps/tool calls without refreshing an unfinished list.
 * 2. On `agent/turn-stopping`, unfinished items are closed through one final
 *    `todo/write` snapshot when a normal turn ends after real work. Idle
 *    sessions left stale by an earlier turn are reconciled on load for the
 *    same reason.
 */

const STATUSES = ['pending', 'in_progress', 'completed']
const PROJECTION_KEY = 'todosProgress'
const TOOL_NAME = 'todo_write'
const PROGRESS_STEP = 5
const PROGRESS_VALUES = Array.from({ length: 100 / PROGRESS_STEP + 1 }, (_, index) => index * PROGRESS_STEP)

export const name = 'dsh-todo-progress'
export const inject = ['tools', 'sessionProjections', 'agents', 'sessions']

const VALID_STATUS = new Set(STATUSES)
const REMINDER_SOURCE_KIND = 'todo-progress-reminder'
const INTERACTIVE_STOP_TOOLS = new Set(['ask_user_question', 'exit_plan_mode'])
const DEFAULT_STEP_THRESHOLD = 2
const DEFAULT_CALL_THRESHOLD = 5

function clampProgress(value, status) {
  if (status === 'completed') return 100
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : 0
  const clamped = Math.max(0, Math.min(100, numeric))
  return Math.round(clamped / PROGRESS_STEP) * PROGRESS_STEP
}

/**
 * Normalize stored todo snapshots, including older built-in `todo/write`
 * events that have no `progress` field at all. Completed legacy items become
 * 100%; other values snap to the nearest 5% step (legacy items without a
 * progress field start at 0%).
 */
function normalizeStoredTodos(raw) {
  if (!Array.isArray(raw)) return []
  const todos = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    if (typeof item.content !== 'string') continue
    const status = VALID_STATUS.has(item.status) ? item.status : 'pending'
    todos.push({
      content: item.content,
      status,
      progress: clampProgress(item.progress, status),
    })
  }
  return todos
}

/**
 * Minimal Standard-Schema-compatible parser: the projection registry only
 * calls `.parse(value)` for persisted state and wire views.
 */
const todosProgressSchema = {
  parse(value) {
    if (value === null) return null
    if (!Array.isArray(value)) throw new TypeError('todosProgress must be an array or null')
    return normalizeStoredTodos(value)
  },
}

const PROGRESS_DESCRIPTION =
  'Percent of this task\'s actual work completed, from 0 to 100 in steps of 5 ' +
  '(0, 5, 10, ..., 100). Required for every item. Raise it in 5-point steps as pieces ' +
  'of the task finish; a completed task must be 100.'

const TODO_TOOL_DESCRIPTION =
  'Record and update a task list to plan multi-step work and show per-task progress; ' +
  'skip it for trivial single-step tasks. Add one todo per concrete step before you start. ' +
  'Every todo carries a `progress` integer from 0 to 100 giving the percentage of THAT task ' +
  'actually completed, not merely its status: start at 0 and move in 5-point steps only ' +
  '(0, 5, 10, ..., 100), raise it as work advances, and set completed tasks to 100. ' +
  'Update progress as soon as a meaningful piece of a task finishes, ' +
  'not only when the whole task is done; never wait until the end to record progress. ' +
  'Always pass the COMPLETE list, preserving unchanged items and their existing progress. ' +
  'While work remains, keep the todos being worked on `in_progress`, several only when work ' +
  'runs in parallel. Mark each todo `completed` as soon as it is done.'

const parameters = {
  type: 'object',
  additionalProperties: false,
  properties: {
    todos: {
      type: 'array',
      description: 'The COMPLETE replacement task list.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          content: {
            type: 'string',
            description: 'What the task is - a short imperative line.',
          },
          status: {
            type: 'string',
            enum: STATUSES,
            description: 'pending (not started) | in_progress (now) | completed (done).',
          },
          progress: {
            type: 'integer',
            enum: PROGRESS_VALUES,
            description: PROGRESS_DESCRIPTION,
          },
        },
        required: ['content', 'status', 'progress'],
      },
    },
  },
  required: ['todos'],
}

const outputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    todos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          content: { type: 'string' },
          status: { type: 'string', enum: STATUSES },
          progress: { type: 'integer', enum: PROGRESS_VALUES },
        },
        required: ['content', 'status', 'progress'],
      },
    },
    counts: {
      type: 'object',
      additionalProperties: false,
      properties: {
        pending: { type: 'integer' },
        inProgress: { type: 'integer' },
        completed: { type: 'integer' },
      },
      required: ['pending', 'inProgress', 'completed'],
    },
  },
  required: ['todos', 'counts'],
}

function invalidArguments(message) {
  const error = new Error(`invalid arguments: ${message}`)
  error.name = 'ToolArgsError'
  error.code = 'INVALID_ARGS'
  error.violations = [message]
  return error
}

/** Strictly validate model-supplied arguments and return canonical entries. */
function validateTodos(raw) {
  if (!Array.isArray(raw)) throw invalidArguments('todos must be an array')
  const todos = []
  const seen = new Set()
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index]
    const path = `todos[${index}]`
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw invalidArguments(`${path} must be an object`)
    }
    for (const key of Object.keys(item)) {
      if (key !== 'content' && key !== 'status' && key !== 'progress') {
        throw invalidArguments(`${path}.${key} is not allowed`)
      }
    }
    if (typeof item.content !== 'string' || item.content.trim() === '') {
      throw invalidArguments(`${path}.content must be a non-empty string`)
    }
    if (!VALID_STATUS.has(item.status)) {
      throw invalidArguments(`${path}.status must be one of pending, in_progress, completed`)
    }
    if (
      typeof item.progress !== 'number' ||
      !Number.isFinite(item.progress) ||
      item.progress < 0 ||
      item.progress > 100 ||
      !Number.isInteger(item.progress) ||
      item.progress % PROGRESS_STEP !== 0
    ) {
      throw invalidArguments(`${path}.progress must be a multiple of 5 from 0 to 100`)
    }
    const content = item.content.trim()
    if (seen.has(content)) {
      throw invalidArguments(`${path}.content duplicates ${JSON.stringify(content)}`)
    }
    seen.add(content)
    todos.push({
      content,
      status: item.status,
      progress: clampProgress(item.progress, item.status),
    })
  }
  return todos
}

/** Whether a todo list exists and still has at least one unfinished item. */
function hasIncompleteTodos(todos) {
  return Array.isArray(todos) && todos.some((item) => item && item.status !== 'completed')
}

function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value >= 1 ? value : fallback
}

/** Deep-freeze a plain JSON message object in place. */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value
  Object.freeze(value)
  for (const key of Object.keys(value)) deepFreeze(value[key])
  return value
}

function createReminderMessage(todos, stepsSince, callsSince) {
  const normalized = normalizeStoredTodos(todos)
  const done = normalized.filter((item) => item.status === 'completed').length
  const lines = normalized
    .map((item, index) => `${index + 1}. [${item.status} ${item.progress}%] ${item.content}`)
    .join('\n')
  const active = normalized.find((item) => item.status === 'in_progress')
  const summary =
    active === undefined
      ? `${done}/${normalized.length} completed`
      : `${done}/${normalized.length} completed · ${active.content}`
  const text = [
    `Task progress reminder (${done}/${normalized.length} completed; ${stepsSince} step(s) / ${callsSince} tool call(s) since the last todo_write):`,
    lines,
    'If any task above has moved forward, call `todo_write` with the COMPLETE updated list in your next step. Update each task\'s progress in 5-point steps (0, 5, ..., 100), mark finished tasks `completed` with 100%, and mark every finished item completed before your final reply.',
  ].join('\n')
  return deepFreeze({
    id: globalThis.crypto.randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: REMINDER_SOURCE_KIND,
      form: 'notice',
      summary,
    },
  })
}

function prependContext(ours, theirs) {
  return [ours, ...(theirs ?? [])]
}

function createEmptyState() {
  return {
    lastSeq: -1,
    openTurn: null,
    openStep: null,
    lastTurnEndReason: null,
    lastTodos: null,
    workToolsAfterFirstTodo: 0,
    stepsSinceTodoWrite: 0,
    callsSinceTodoWrite: 0,
    expectedToolCallsInStep: 0,
    seenPostExecuteInStep: 0,
    currentStepHasTodoWrite: false,
    currentStepReminded: false,
    lastStepHadInteractiveStop: false,
    lastAssistantInterrupted: false,
  }
}

function resetForTurn(state, turn) {
  state.openTurn = turn
  state.openStep = null
  state.lastTurnEndReason = null
  state.lastTodos = null
  state.workToolsAfterFirstTodo = 0
  state.stepsSinceTodoWrite = 0
  state.callsSinceTodoWrite = 0
  state.expectedToolCallsInStep = 0
  state.seenPostExecuteInStep = 0
  state.currentStepHasTodoWrite = false
  state.currentStepReminded = false
  state.lastStepHadInteractiveStop = false
  state.lastAssistantInterrupted = false
}

/**
 * Fold one committed session event into a session's guard state. Events arrive
 * in order; the seq guard makes seeding plus live updates idempotent.
 */
function advanceState(state, event) {
  if (event === null || typeof event !== 'object') return
  if (typeof event.seq === 'number') {
    if (event.seq <= state.lastSeq) return
    state.lastSeq = event.seq
  }

  switch (event.type) {
    case 'turn/start':
      resetForTurn(state, event.data?.turn)
      break
    case 'turn/end':
      state.openTurn = null
      state.openStep = null
      state.lastTurnEndReason = event.data?.reason?.kind ?? null
      break
    case 'step/start':
      state.openStep = event.data?.step ?? null
      state.expectedToolCallsInStep = 0
      state.seenPostExecuteInStep = 0
      state.currentStepHasTodoWrite = false
      state.currentStepReminded = false
      state.lastStepHadInteractiveStop = false
      break
    case 'step/end':
      state.openStep = null
      break
    case 'assistant/message': {
      const data = event.data ?? {}
      state.lastAssistantInterrupted =
        data.interrupted === true || data.message?.interrupted === true
      const content = Array.isArray(data.message?.content) ? data.message.content : []
      const toolCalls = content.filter((block) => block !== null && block?.type === 'tool-call')
      state.expectedToolCallsInStep = toolCalls.length
      state.seenPostExecuteInStep = 0
      if (toolCalls.length > 0) {
        const hasTodoWrite = toolCalls.some((block) => block.name === TOOL_NAME)
        state.currentStepHasTodoWrite = hasTodoWrite
        state.lastStepHadInteractiveStop = toolCalls.some((block) =>
          INTERACTIVE_STOP_TOOLS.has(block.name),
        )
        if (hasTodoWrite) {
          state.stepsSinceTodoWrite = 0
          state.callsSinceTodoWrite = 0
        } else if (hasIncompleteTodos(state.lastTodos)) {
          state.stepsSinceTodoWrite += 1
        }
      }
      break
    }
    case 'todo/write':
      state.lastTodos = normalizeStoredTodos(event.data?.todos)
      state.currentStepHasTodoWrite = true
      state.stepsSinceTodoWrite = 0
      state.callsSinceTodoWrite = 0
      break
    case 'tool/call':
    case 'tool/ptc-dispatch-start': {
      const toolName = event.data?.name
      if (toolName === TOOL_NAME) {
        state.currentStepHasTodoWrite = true
        state.stepsSinceTodoWrite = 0
        state.callsSinceTodoWrite = 0
      } else if (typeof toolName === 'string' && state.lastTodos !== null) {
        state.workToolsAfterFirstTodo += 1
        if (!state.currentStepHasTodoWrite && hasIncompleteTodos(state.lastTodos)) {
          state.callsSinceTodoWrite += 1
        }
        if (INTERACTIVE_STOP_TOOLS.has(toolName)) {
          state.lastStepHadInteractiveStop = true
        }
      }
      break
    }
    default:
      break
  }
}

const todoProgressTool = {
  name: TOOL_NAME,
  host: 'independent',
  description: TODO_TOOL_DESCRIPTION,
  parameters,
  output: {
    schema: outputSchema,
    render(_args, value) {
      return [
        {
          type: 'text',
          text:
            `Updated todo list: ${value.counts.pending} pending, ` +
            `${value.counts.inProgress} in progress, ${value.counts.completed} completed.`,
        },
      ]
    },
  },
  execute(args, exec) {
    const todos = validateTodos(args.todos)
    if (!exec.agent || !exec.agent.session || typeof exec.agent.session.append !== 'function') {
      throw new Error('todo_write requires an owning agent session')
    }
    exec.agent.session.append('todo/write', { todos })
    const count = (status) => todos.filter((todo) => todo.status === status).length
    return Promise.resolve({
      todos,
      counts: {
        pending: count('pending'),
        inProgress: count('in_progress'),
        completed: count('completed'),
      },
    })
  },
  presentCall(args) {
    return {
      card: 'generic',
      title: 'Update todo list',
      kind: 'other',
      rawInput: args.todos,
    }
  },
}

export async function apply(ctx, rawConfig = {}) {
  const projection = await ctx.sessionProjections.register({
    key: PROJECTION_KEY,
    stateVersion: 1,
    stateSchema: todosProgressSchema,
    init: () => null,
    apply: (state, event) => {
      if (event.type === 'todo/write') return normalizeStoredTodos(event.data && event.data.todos)
      if (event.type === 'turn/start') return null
      return state
    },
    wire: {
      viewSchema: todosProgressSchema,
      view: (state) => state,
      summary: false,
    },
  })

  let disposed = false
  const stepThreshold = positiveInteger(rawConfig?.stepThreshold, DEFAULT_STEP_THRESHOLD)
  const callThreshold = positiveInteger(rawConfig?.callThreshold, DEFAULT_CALL_THRESHOLD)
  const autoCompleteOnTurnEnd =
    typeof rawConfig?.autoCompleteOnTurnEnd === 'boolean' ? rawConfig.autoCompleteOnTurnEnd : true
  const states = new WeakMap()

  /** Read committed history through the asynchronous DSH 0.4 session API. */
  const readSessionEvents = async (session) => {
    if (typeof session?.readEvents !== 'function') return []
    try {
      const events = await session.readEvents()
      return Array.isArray(events) ? events : []
    } catch {
      // A cold or disposed session has no readable log; tracking restarts empty.
      return []
    }
  }

  const currentTodos = (session, state) => {
    try {
      if (typeof projection?.stateOf === 'function') {
        const projected = projection.stateOf(session)
        if (Array.isArray(projected)) return normalizeStoredTodos(projected)
      }
    } catch {
      // The projection registry may be absent in a minimal composition.
    }
    return normalizeStoredTodos(state.lastTodos)
  }

  const listSessions = () => {
    if (typeof ctx.sessions?.list !== 'function') return []
    try {
      return ctx.sessions.list()
    } catch {
      return []
    }
  }

  const completeTodos = (session, todos, where) => {
    const completedTodos = normalizeStoredTodos(todos).map((item) => ({
      content: item.content,
      status: 'completed',
      progress: 100,
    }))
    if (completedTodos.length === 0) return false
    try {
      session.append('todo/write', { todos: completedTodos })
      return true
    } catch (error) {
      ctx.logger?.warn?.(
        `dsh-todo-progress: could not complete todos ${where}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return false
    }
  }

  const qualifiesForCompletion = (state, todos) =>
    hasIncompleteTodos(todos) &&
    (state.workToolsAfterFirstTodo > 0 ||
      todos.some((item) => item !== null && item?.status === 'completed'))

  /** Heal stale lists from earlier idle sessions when this plugin (re)loads. */
  const reconcileIdleSession = (session, state) => {
    if (!autoCompleteOnTurnEnd || disposed) return
    if (state.openTurn !== null || state.openStep !== null) return
    if (state.lastTurnEndReason !== 'completed') return
    if (state.lastAssistantInterrupted || state.lastStepHadInteractiveStop) return
    const todos = currentTodos(session, state)
    if (!qualifiesForCompletion(state, todos)) return
    completeTodos(session, todos, 'when loading an idle session')
  }

  /**
   * Seed guard state from committed history. `Session.readEvents()` captures
   * its range when called; events committed while it is in flight are buffered
   * in `pending` and folded in order after the snapshot.
   */
  const seedSession = (session) => {
    const existing = states.get(session)
    if (existing !== undefined) return existing
    const record = { state: createEmptyState(), ready: false, pending: [], promise: null }
    states.set(session, record)
    record.promise = (async () => {
      const events = await readSessionEvents(session)
      if (states.get(session) !== record || disposed) return record.state
      let startIndex = 0
      for (let index = events.length - 1; index >= 0; index -= 1) {
        if (events[index]?.type === 'turn/start') {
          startIndex = index
          break
        }
      }
      for (let index = startIndex; index < events.length; index += 1) {
        advanceState(record.state, events[index])
      }
      for (const event of record.pending) advanceState(record.state, event)
      record.pending = []
      record.ready = true
      reconcileIdleSession(session, record.state)
      return record.state
    })()
    return record
  }

  /** Resolve a session's seeded guard state. */
  const stateFor = async (session) => (await seedSession(session).promise)

  /** agent -> disposer which removes this plugin's tool from that agent's scope */
  const mounts = new Map()
  /** agent -> pending retry timer for a remount that collided with the outgoing plugin copy */
  const retries = new Map()
  const MOUNT_RETRY_MS = 30
  const MAX_MOUNT_RETRIES = 20

  const mount = (agent, attempt = 0) => {
    if (disposed || agent === null || agent === undefined || mounts.has(agent)) return
    const tools = agent.ctx && agent.ctx.tools
    if (tools === null || tools === undefined || typeof tools.register !== 'function') return
    let stop
    try {
      stop = ctx.effect(() => {
        const unregister = tools.register(todoProgressTool)
        return () => {
          try {
            if (typeof unregister === 'function') unregister()
          } catch {
            // The agent scope may already be tearing down.
          }
          mounts.delete(agent)
        }
      })
    } catch (error) {
      // Hot reload applies the new plugin before the old copy finishes
      // disposing, so the same agent scope can briefly still hold the outgoing
      // todo_write registration. Retry just after that teardown completes.
      if (!disposed && attempt < MAX_MOUNT_RETRIES) {
        const timer = setTimeout(() => {
          retries.delete(agent)
          mount(agent, attempt + 1)
        }, MOUNT_RETRY_MS)
        timer.unref?.()
        retries.set(agent, timer)
      } else if (attempt === 0 || attempt === MAX_MOUNT_RETRIES) {
        ctx.logger?.warn?.(
          `dsh-todo-progress: could not mount todo_write for agent ${String(agent.id)}: ${String(error)}`,
        )
      }
      return
    }
    mounts.set(agent, stop)
  }

  ctx.on('agent/created', ({ agent }) => {
    mount(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    const timer = retries.get(agent)
    if (timer !== undefined) {
      clearTimeout(timer)
      retries.delete(agent)
    }
    const stop = mounts.get(agent)
    if (stop === undefined) return
    try {
      stop()
    } catch {
      mounts.delete(agent)
    }
  })

  for (const agent of ctx.agents.list()) mount(agent)

  // --- progress guard -------------------------------------------------------
  ctx.on('session/created', (session) => {
    states.delete(session)
    // readEvents resolves asynchronously, so stale idle lists are healed after
    // the session announcement has settled.
    seedSession(session)
  })
  ctx.on('session/disposed', (session) => {
    states.delete(session)
  })
  ctx.on('session/event', (session, event) => {
    const record = seedSession(session)
    if (record.ready) advanceState(record.state, event)
    else record.pending.push(event)
  })

  await Promise.all(
    listSessions().map(async (session) => {
      const state = await stateFor(session)
      reconcileIdleSession(session, state)
    }),
  )

  ctx.on('tools/post-execute', async (exec, _result, next) => {
    const downstream = await next()
    const agent = exec?.agent
    if (agent === undefined || agent.session === undefined) return downstream
    // Nested run_code calls have their own post-execute; the top-level call is
    // the one that ends a step's batch.
    if (exec.parent !== undefined) return downstream

    const session = agent.session
    const state = await stateFor(session)
    if (disposed) return downstream
    state.seenPostExecuteInStep += 1
    if (exec.name === TOOL_NAME || state.currentStepHasTodoWrite) return downstream
    if (state.currentStepReminded || state.lastStepHadInteractiveStop) return downstream
    if (
      state.expectedToolCallsInStep > 0 &&
      state.seenPostExecuteInStep < state.expectedToolCallsInStep
    ) {
      return downstream
    }

    const todos = currentTodos(session, state)
    if (!hasIncompleteTodos(todos)) return downstream
    const hitStepThreshold = state.stepsSinceTodoWrite >= stepThreshold
    const hitCallThreshold =
      state.stepsSinceTodoWrite >= 1 && state.callsSinceTodoWrite >= callThreshold
    if (!hitStepThreshold && !hitCallThreshold) return downstream

    const stepsSince = state.stepsSinceTodoWrite
    const callsSince = state.callsSinceTodoWrite
    state.currentStepReminded = true
    state.stepsSinceTodoWrite = 0
    state.callsSinceTodoWrite = 0
    const reminder = createReminderMessage(todos, stepsSince, callsSince)

    if (downstream?.kind === 'block') {
      return {
        kind: 'block',
        feedback: downstream.feedback,
        additionalContexts: prependContext(reminder, downstream.additionalContexts),
      }
    }
    return {
      ...(downstream ?? {}),
      additionalContexts: prependContext(reminder, downstream?.additionalContexts),
    }
  })

  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    if (!autoCompleteOnTurnEnd || signal?.aborted) return
    // Fresh steering means another step is already queued; the turn is not over.
    if (agent?.inbox?.nextStep && agent.inbox.nextStep.length > 0) return

    const session = agent?.session
    if (session === undefined) return
    const state = await stateFor(session)
    if (disposed || signal?.aborted) return
    if (agent?.inbox?.nextStep && agent.inbox.nextStep.length > 0) return
    if (state.openTurn !== turn || state.openStep !== null) return
    if (state.lastAssistantInterrupted || state.lastStepHadInteractiveStop) return

    const todos = currentTodos(session, state)
    if (!qualifiesForCompletion(state, todos)) return
    completeTodos(session, todos, 'at turn end')
  })

  ctx.effect(() => () => {
    disposed = true
    for (const timer of retries.values()) clearTimeout(timer)
    retries.clear()
    for (const stop of [...mounts.values()]) {
      try {
        stop()
      } catch {
        // Best effort during plugin unload.
      }
    }
    mounts.clear()
  })
}
