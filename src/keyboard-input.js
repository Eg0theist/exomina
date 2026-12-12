// Some IME boundary keydowns report isComposing=false but still carry 229.
// Keep these events with the input method before handling app shortcuts.
export function isComposingKey(event) {
  const native = event.nativeEvent || event;
  return !!(native.isComposing || native.keyCode === 229);
}
