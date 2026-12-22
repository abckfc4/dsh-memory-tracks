window.__ModuleLoader__.load({
  id: 'dsh-memory-tracks',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const PANEL_ID = 'memory-tracks';
    const VAULT = 'http://127.0.0.1:18800/vault';
    const MEM = 'http://127.0.0.1:18800/ui';

    // 图标：一圈年轮（螺旋）——和左栏那一列线性图标同一个尺寸与笔触
    function RingIcon(props) {
      const size = (props && props.size) || 20;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('circle', { cx: 12, cy: 12, r: 3.4 }),
        h('path', { d: 'M12 8.6a3.4 3.4 0 0 1 3.4 3.4' }),
        h('path', { d: 'M12 5.2a6.8 6.8 0 0 1 6.8 6.8' }),
        h('path', { d: 'M12 1.8a10.2 10.2 0 0 1 10.2 10.2' }),
        h('path', { d: 'M12 15.4a3.4 3.4 0 0 1-3.4-3.4' }),
        h('path', { d: 'M12 18.8a6.8 6.8 0 0 1-6.8-6.8' }),
        h('path', { d: 'M12 22.2A10.2 10.2 0 0 1 1.8 12' }),
      );
    }

    function MemoryPage() {
      const bar = h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '10px 16px',
            borderBottom: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.18))',
            font: '13px/1.4 system-ui, -apple-system, "Microsoft YaHei", sans-serif',
            background: 'var(--dsw-alias-bg-elevated, rgba(0,0,0,.02))',
          },
        },
        h('span', { style: { fontWeight: 600 } }, '多轨记忆 · 工作台'),
        h('span', { style: { opacity: 0.55 } }, '总览 · 功能开关 · 记忆库 · 自动整理 · 数据与备份'),
        h('span', { style: { flex: 1 } }),
        h(
          'button',
          {
            type: 'button',
            onClick: () => window.open(MEM, '_blank', 'noopener'),
            style: btnStyle(false),
            title: '在独立窗口里打开（可以全屏查看）',
          },
          '新窗口打开',
        ),
      );

      const frame = h('iframe', {
        src: MEM,
        title: '记忆工作台',
        style: { flex: 1, width: '100%', border: 0, display: 'block', background: '#f5f3ee' },
      });

      return h(
        'div',
        { style: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
        bar,
        frame,
      );
    }

    function btnStyle(busy) {
      return {
        height: 26,
        padding: '0 10px',
        borderRadius: 13,
        border: '1px solid var(--dsw-alias-border-subtle, rgba(140,180,255,.25))',
        background: 'transparent',
        color: 'var(--dsw-alias-text-secondary, #8fa8cc)',
        font: '12px/1 system-ui, -apple-system, "Microsoft YaHei", sans-serif',
        cursor: busy ? 'default' : 'pointer',
        opacity: busy ? 0.55 : 1,
      };
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx.slots || (ctx.get && ctx.get('slots'));
        if (!slots) return;
        // 主面板：点左栏那一项就切到这一页
        slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID }, MemoryPage));
        // 左栏固定入口
        slots.inject('sidebar.panellist', () =>
          slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 22, label: () => '记忆' },
            RingIcon,
          ),
        );
      },
    };
  },
});
