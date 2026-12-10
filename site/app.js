// 官网首页交互：主题切换、滚动入场、复制代码、导航吸顶
(() => {
  const root = document.documentElement;
  const THEME_KEY = 'ao-theme';

  // 主题：URL 参数 > 本地存储 > 系统偏好（?theme=dark 便于分享与截图）
  const qs = new URLSearchParams(location.search).get('theme');
  const saved = localStorage.getItem(THEME_KEY);
  if (qs === 'light' || qs === 'dark') {
    root.dataset.theme = qs;
  } else if (saved === 'light' || saved === 'dark') {
    root.dataset.theme = saved;
  } else if (window.matchMedia('(prefers-color-scheme: light)').matches) {
    root.dataset.theme = 'light';
  }

  const toggle = document.getElementById('theme-toggle');
  toggle?.addEventListener('click', () => {
    const next = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = next;
    localStorage.setItem(THEME_KEY, next);
  });

  // 导航吸顶阴影
  const nav = document.getElementById('nav');
  const onScroll = () => nav?.classList.toggle('is-stuck', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  // 滚动入场
  const reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add('in');
          io.unobserve(e.target);
        }
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    reveals.forEach((el, i) => {
      el.style.transitionDelay = `${Math.min(i % 6, 5) * 40}ms`;
      io.observe(el);
    });
  } else {
    reveals.forEach((el) => el.classList.add('in'));
  }

  // 复制代码
  document.querySelectorAll('.copy').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = document.getElementById(btn.dataset.copy);
      if (!target) return;
      const text = target.textContent.replace(/\u00a0/g, ' ');
      try {
        await navigator.clipboard.writeText(text.trim());
      } catch {
        // 非安全上下文兜底
        const ta = document.createElement('textarea');
        ta.value = text.trim();
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      const raw = btn.textContent;
      btn.textContent = '已复制';
      btn.classList.add('done');
      setTimeout(() => {
        btn.textContent = raw;
        btn.classList.remove('done');
      }, 1600);
    });
  });
})();
