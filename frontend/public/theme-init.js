(() => {
  let theme = 'dark'
  try {
    theme = localStorage.getItem('theme') || 'dark'
  } catch {}
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme)
})()
