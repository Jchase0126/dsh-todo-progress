/**
 * dsh-todo-progress - host half.
 *
 * Registers a progress-aware `todosProgress` session projection and shadows the
 * built-in `todo_write` tool in every live agent's tool scope. The original
 * `todo/write` session event is still the source of truth; each entry simply
 * carries an additional `progress` percentage that the web client renders.
 */

const STATUSES = ['pending', 'in_progress', 'completed']
const PROJECTION_KEY = 'todosProgress'
const TOOL_NAME = 'todo_write'
const PROGRESS_STEP = 5
const PROGRESS_VALUES = Array.from({ length: 100 / PROGRESS_STEP + 1 }, (_, index) => index * PROGRESS_STEP)

export const name = 'dsh-todo-progress'
export const inject = ['tools', 'sessionProjections', 'agents']

const VALID_STATUS = new Set(STATUSES)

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

export async function apply(ctx) {
  await ctx.sessionProjections.register({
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
