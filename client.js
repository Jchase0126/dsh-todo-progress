/**
 * dsh-todo-progress - browser half.
 *
 * Shadows the built-in conversation todo dock (same slot, same cell id, lower
 * priority) and renders a compact progress bar and percentage beneath every
 * task. Data comes from the host `todosProgress` session projection.
 */
window.__ModuleLoader__.load({
  id: 'dsh-todo-progress',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PROJECTION_KEY = 'todosProgress'

    const CSS = `
.dtp-root{
  box-sizing:border-box;
  width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));
  max-width:calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));
  --dsw-elevation-stroke-color:var(--dsw-alias-border-l1);
  border:0;
  border-radius:var(--dsw-radius-lg);
  background:var(--dsw-specific-menu);
  -webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);
  backdrop-filter:var(--dsw-menu-backdrop-filter);
  box-shadow:var(--dsw-elevation-panel);
  --dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);
  flex:none;
  margin:0 auto;
  overflow:hidden;
}
.dtp-body{display:flex;flex-direction:column;gap:8px;padding:6px 12px}
.dtp-header{
  display:flex;align-items:center;gap:10px;width:100%;padding:0;margin:0;
  border:none;background:none;text-align:left;font:inherit;color:inherit;cursor:pointer;
}
.dtp-lead{display:grid;place-items:center;width:16px;height:16px;flex:none;color:var(--dsw-alias-label-tertiary)}
.dtp-title{flex:none;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:24px;white-space:nowrap}
.dtp-summary{
  flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  color:var(--dsw-alias-label-tertiary);font-size:13px;font-weight:400;line-height:20px;
}
.dtp-chevron{display:grid;place-items:center;flex:none;color:var(--dsw-alias-label-tertiary)}
.dtp-list{
  display:flex;flex-direction:column;gap:9px;max-height:min(300px,42vh);
  margin:0;padding:0 2px 0 0;list-style:none;overflow-y:auto;
  scrollbar-width:thin;scrollbar-color:var(--dsh-scrollbar-thumb) transparent;
}
.dtp-item{display:flex;align-items:flex-start;gap:10px;min-width:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.dtp-glyph{display:grid;place-items:center;flex:none;width:16px;height:20px}
.dtp-main{display:flex;flex:1;flex-direction:column;gap:4px;min-width:0}
.dtp-line{display:flex;align-items:center;gap:10px;min-width:0}
.dtp-content{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dtp-percent{flex:none;min-width:34px;text-align:right;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:20px;font-variant-numeric:tabular-nums}
.dtp-track{
  box-sizing:border-box;width:100%;height:4px;overflow:hidden;border-radius:999px;
  background:var(--dsw-alias-interactive-bg-hover,rgba(128,140,160,.18));
}
.dtp-fill{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-label-tertiary);transition:width .25s ease,background-color .2s ease}
.dtp-item[data-status="pending"] .dtp-fill{background:var(--dsw-alias-label-tertiary)}
.dtp-item[data-status="in_progress"] .dtp-fill{background:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#4d8dff))}
.dtp-item[data-status="completed"] .dtp-fill{background:var(--dsw-alias-state-success-primary,#32b36b)}
.dtp-item[data-status="in_progress"] .dtp-percent{color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#4d8dff));font-weight:500}
.dtp-item[data-status="completed"] .dtp-percent{color:var(--dsw-alias-state-success-primary,#32b36b)}
.dtp-dot{position:relative;display:inline-block;flex:none;width:10px;height:10px}
.dtp-dot::after{content:"";position:absolute;inset:20%;border-radius:50%;background:currentColor}
.dtp-dot[data-state="done"]{color:var(--dsw-alias-state-success-primary,#32b36b)}
.dtp-dot[data-state="idle"]{color:var(--dsw-alias-state-idle-primary,var(--dsw-alias-label-tertiary))}
.dtp-spin{position:relative;display:inline-block;flex:none;width:14px;height:14px}
.dtp-spin::before,.dtp-spin::after{content:"";position:absolute;inset:1px;box-sizing:border-box;border:2px solid transparent;border-radius:50%}
.dtp-spin::before{border-color:var(--dsw-alias-label-tertiary);opacity:.22}
.dtp-spin::after{
  border-top-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#4d8dff));
  border-right-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#4d8dff));
  animation:dtp-spin-rotate 1.2s linear infinite;
}
@keyframes dtp-spin-rotate{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){
  .dtp-spin::after{animation-duration:2.4s}
  .dtp-fill{transition:none}
}
`

    function ChecklistIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 16,
          height: 16,
          fill: 'none',
          'aria-hidden': true,
        },
        h('path', {
          d: 'M2.2 4.1l1.0 1.0 2.0-2.0M2.2 8.1l1.0 1.0 2.0-2.0M2.2 12.1l1.0 1.0 2.0-2.0M8.2 4.4h5.3M8.2 8.4h5.3M8.2 12.4h5.3',
          stroke: 'currentColor',
          strokeWidth: 1.35,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function ChevronIcon({ up }) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 14,
          height: 14,
          fill: 'none',
          'aria-hidden': true,
        },
        h('path', {
          d: up ? 'M3.6 10.1L8 5.7l4.4 4.4' : 'M3.6 5.9L8 10.3l4.4-4.4',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function statusLabel(status, t) {
      if (status === 'completed') return t('todo.status.completed')
      if (status === 'in_progress') return t('todo.status.inProgress')
      return t('todo.status.pending')
    }

    function progressLabel(todos, t) {
      const done = todos.filter((item) => item.status === 'completed').length
      const active = todos.filter((item) => item.status === 'in_progress').length
      const pending = todos.length - done - active
      return [
        ...(done > 0 ? [t('todo.progress.done', { done })] : []),
        ...(active > 0 ? [t('todo.progress.active', { active })] : []),
        ...(pending > 0 ? [t('todo.progress.pending', { pending })] : []),
      ].join('\u2002\u00b7\u2002')
    }

    function Glyph({ status, t }) {
      if (status === 'in_progress') {
        return h('span', { className: 'dtp-glyph', role: 'img', 'aria-label': statusLabel(status, t) },
          h('span', { className: 'dtp-spin', 'aria-hidden': true }),
        )
      }
      return h('span', { className: 'dtp-glyph', role: 'img', 'aria-label': statusLabel(status, t) },
        h('span', {
          className: 'dtp-dot',
          'data-state': status === 'completed' ? 'done' : 'idle',
          'aria-hidden': true,
        }),
      )
    }

    function progressOf(item) {
      if (item.status === 'completed') return 100
      const numeric = typeof item.progress === 'number' && Number.isFinite(item.progress)
        ? item.progress
        : 0
      const clamped = Math.max(0, Math.min(100, numeric))
      return Math.round(clamped / 5) * 5
    }

    function TodoPanel({ todos, t }) {
      // Keep the progress visible by default; one click on the header folds it away.
      const [collapsed, setCollapsed] = React.useState(false)
      if (todos.length === 0) return null
      return h(
        React.Fragment,
        null,
        h('style', null, CSS),
        h(
          'section',
          {
            className: 'dtp-root',
            'data-testid': 'todo-panel',
            'data-todo-progress': 'true',
            'aria-label': t('todo.title'),
          },
          h(
            'div',
            { className: 'dtp-body' },
            h(
              'button',
              {
                type: 'button',
                className: 'dtp-header',
                'aria-expanded': !collapsed,
                onClick: () => setCollapsed((value) => !value),
              },
              h('span', { className: 'dtp-lead', 'aria-hidden': true }, h(ChecklistIcon)),
              h('span', { className: 'dtp-title' }, t('todo.title')),
              h('span', { className: 'dtp-summary' }, progressLabel(todos, t)),
              h('span', { className: 'dtp-chevron', 'aria-hidden': true }, h(ChevronIcon, { up: collapsed })),
            ),
            !collapsed &&
              h(
                'ul',
                { className: 'dtp-list' },
                todos.map((item) => {
                  const progress = progressOf(item)
                  return h(
                    'li',
                    { className: 'dtp-item', 'data-status': item.status, key: item.content },
                    h(Glyph, { status: item.status, t }),
                    h(
                      'div',
                      { className: 'dtp-main' },
                      h(
                        'div',
                        { className: 'dtp-line' },
                        h('span', { className: 'dtp-content', title: item.content }, item.content),
                        h('span', { className: 'dtp-percent' }, `${progress}%`),
                      ),
                      h(
                        'div',
                        {
                          className: 'dtp-track',
                          role: 'progressbar',
                          'aria-label': item.content,
                          'aria-valuemin': 0,
                          'aria-valuemax': 100,
                          'aria-valuenow': progress,
                          'aria-valuetext': `${progress}%`,
                        },
                        h('span', { className: 'dtp-fill', style: { width: `${progress}%` } }),
                      ),
                    ),
                  )
                }),
              ),
          ),
        ),
      )
    }

    function TodoDock({ useProjection, t }) {
      const projected = useProjection(PROJECTION_KEY)
      const todos = Array.isArray(projected) ? projected : []
      return h(TodoPanel, { todos, t })
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.dock',
              id: 'todo',
              priority: -1,
              order: 0,
              locale: 'conversation',
            },
            TodoDock,
          ),
        )
      },
    }
  },
})
