/** Is a key pressed there typed into something (the code editor is contenteditable), not meant for the circuit? */
export const typingIn = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || !!el.closest("input, textarea, select"));
