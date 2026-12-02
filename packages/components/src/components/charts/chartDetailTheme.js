// Carry the app's visualization tokens across the shared dialog's teleport.
export function chartDetailTheme(element) {
  const style = getComputedStyle(element)
  const themeStyle = Object.fromEntries(
    Array.from({ length: style.length }, (_, index) => style[index])
      .filter(
        key =>
          key.startsWith('--dot-') ||
          [
            '--foreground',
            '--background',
            '--popover',
            '--popover-foreground',
            '--muted',
            '--muted-foreground',
            '--border',
            '--primary',
            '--primary-foreground',
            '--accent',
            '--accent-foreground',
            '--ring',
            '--input',
            '--radius',
          ].includes(key)
      )
      .map(key => [key, style.getPropertyValue(key)])
  )
  themeStyle.fontFamily = style.fontFamily
  return { themeStyle, dark: !!element.closest('.dark') }
}
