/** 轻量右下角提示条。最多同时显示 3 条，超出的挤掉最旧的。 */

const MAX_TOASTS = 3;

export function toast(message, type = "info", timeout = 3400) {
  const stack = document.getElementById("toast-stack");
  if (!stack || !message) return;

  while (stack.children.length >= MAX_TOASTS) {
    stack.removeChild(stack.firstChild);
  }

  const node = document.createElement("div");
  node.className = `toast ${type}`;
  node.textContent = message;
  stack.appendChild(node);

  window.setTimeout(() => {
    node.style.transition = "opacity .2s, transform .2s";
    node.style.opacity = "0";
    node.style.transform = "translateY(6px)";
    window.setTimeout(() => node.remove(), 220);
  }, timeout);
}
