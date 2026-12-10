// Global custom dropdown overlay for all <select> elements
// Replaces the unstylable native OS popup with a themed floating menu while
// preserving every <select>'s native value, options, optgroups, hidden
// placeholders, disabled state, and "change" event listeners.

let activeMenu = null;
let activeAnchor = null;
let anchorDisconnectObserver = null;

export function closeCustomMenu() {
  if (anchorDisconnectObserver) {
    anchorDisconnectObserver.disconnect();
    anchorDisconnectObserver = null;
  }
  if (activeMenu) {
    activeMenu.remove();
    activeMenu = null;
  }
  if (activeAnchor) {
    activeAnchor.classList.remove("select-open");
    activeAnchor = null;
  }
}

function positionAndShowMenu(menu, anchorEl) {
  document.body.appendChild(menu);

  const rect = anchorEl.getBoundingClientRect();
  const minW = Math.max(rect.width, 132);
  menu.style.minWidth = `${Math.round(minW)}px`;

  const menuRect = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 5;

  let top = rect.bottom + gap;
  let openUp = false;
  const spaceBelow = vh - rect.bottom - gap - 10;
  const spaceAbove = rect.top - gap - 10;
  if (menuRect.height > spaceBelow && spaceAbove > spaceBelow) {
    openUp = true;
    const clampedH = Math.min(menuRect.height, Math.max(100, spaceAbove));
    if (menuRect.height > spaceAbove) {
      menu.style.maxHeight = `${Math.floor(clampedH)}px`;
    }
    top = Math.max(10, rect.top - gap - clampedH);
  } else if (menuRect.height > spaceBelow) {
    menu.style.maxHeight = `${Math.max(100, Math.floor(spaceBelow))}px`;
  }

  // Re-measure width after maxHeight clamping in case a vertical scrollbar appeared
  if (menu.scrollHeight > menu.clientHeight) {
    const sbW = Math.max(0, menu.offsetWidth - menu.clientWidth);
    if (sbW > 0) {
      menu.style.minWidth = `${Math.round(Math.max(minW, menuRect.width + sbW))}px`;
    }
  }
  const finalRect = menu.getBoundingClientRect();

  let left = rect.left;
  if (left + finalRect.width > vw - 10) {
    left = Math.max(10, rect.right - finalRect.width);
  }

  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  if (openUp) menu.classList.add("open-up");

  activeMenu = menu;
  activeAnchor = anchorEl;
  anchorEl.classList.add("select-open");

  if (typeof MutationObserver !== "undefined") {
    anchorDisconnectObserver = new MutationObserver(() => {
      if (activeAnchor && !activeAnchor.isConnected) {
        closeCustomMenu();
      }
    });
    anchorDisconnectObserver.observe(document.body, { childList: true, subtree: true });
  }

  const selItem = menu.querySelector(".ui-menu-opt.selected, .custom-select-opt.selected");
  if (selItem) {
    // Scroll menu container directly without triggering ancestor scroll events
    const targetTop = selItem.offsetTop - Math.max(0, (menu.clientHeight - selItem.offsetHeight) / 2);
    menu.scrollTop = Math.max(0, targetTop);
  }

  requestAnimationFrame(() => {
    if (!activeAnchor || !activeAnchor.isConnected) {
      closeCustomMenu();
      return;
    }
    menu.classList.add("visible");
  });
}

function openMenuFor(selectEl) {
  if (selectEl.disabled || !selectEl.isConnected) return;
  if (activeAnchor === selectEl && activeMenu) {
    closeCustomMenu();
    return;
  }
  closeCustomMenu();

  const menu = document.createElement("div");
  menu.className = "ui-menu custom-select-menu";
  menu.style.position = "fixed";
  menu.style.zIndex = "9999";
  menu.style.maxHeight = "290px";
  menu.style.overflowY = "auto";
  menu.setAttribute("role", "listbox");

  const addOptionItem = (opt) => {
    if (opt.hidden) return;
    const item = document.createElement("button");
    item.type = "button";
    item.className = "ui-menu-opt custom-select-opt";
    if (opt.value === selectEl.value) item.classList.add("selected");
    if (opt.disabled) item.disabled = true;
    item.textContent = opt.textContent;
    item.dataset.val = opt.value;
    item.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      if (opt.disabled || !selectEl.isConnected) {
        closeCustomMenu();
        return;
      }
      const changed = selectEl.value !== opt.value;
      selectEl.value = opt.value;
      closeCustomMenu();
      if (changed) {
        selectEl.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    menu.appendChild(item);
  };

  for (const child of Array.from(selectEl.children)) {
    if (child.tagName === "OPTGROUP") {
      const grpLabel = document.createElement("div");
      grpLabel.className = "ui-menu-group custom-select-group";
      grpLabel.textContent = child.label;
      menu.appendChild(grpLabel);
      for (const opt of Array.from(child.children)) {
        if (opt.tagName === "OPTION") addOptionItem(opt);
      }
    } else if (child.tagName === "OPTION") {
      addOptionItem(child);
    }
  }

  positionAndShowMenu(menu, selectEl);
}

export function initCustomSelects() {
  document.addEventListener(
    "mousedown",
    (e) => {
      const sel = e.target.closest?.("select");
      if (sel) {
        e.preventDefault();
        e.stopPropagation();
        openMenuFor(sel);
        return;
      }
      if (activeAnchor && activeAnchor.contains(e.target)) return;
      if (activeMenu && !activeMenu.contains(e.target)) closeCustomMenu();
    },
    true
  );

  document.addEventListener("keydown", (e) => {
    if (activeMenu) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        const anchor = activeAnchor;
        closeCustomMenu();
        anchor?.focus?.();
        return;
      }
      if (
        e.key === "ArrowDown" ||
        e.key === "ArrowUp" ||
        e.key === "Home" ||
        e.key === "End" ||
        e.key === "Enter" ||
        e.key === " "
      ) {
        const opts = Array.from(activeMenu.querySelectorAll(".custom-select-opt:not(:disabled)"));
        if (opts.length > 0) {
          e.preventDefault();
          e.stopImmediatePropagation();
          const curFocused = opts.indexOf(document.activeElement);
          const curSelected = opts.findIndex((el) => el.classList.contains("selected"));
          const curIdx = curFocused >= 0 ? curFocused : curSelected >= 0 ? curSelected : 0;

          if (e.key === "Enter" || e.key === " ") {
            const anchor = activeAnchor;
            opts[curIdx]?.click();
            anchor?.focus?.();
            return;
          }
          let nextIdx = curIdx;
          if (e.key === "ArrowDown") nextIdx = (curIdx + 1) % opts.length;
          else if (e.key === "ArrowUp") nextIdx = (curIdx - 1 + opts.length) % opts.length;
          else if (e.key === "Home") nextIdx = 0;
          else if (e.key === "End") nextIdx = opts.length - 1;

          const target = opts[nextIdx];
          if (target) {
            target.focus();
            const top = target.offsetTop;
            const bot = top + target.offsetHeight;
            if (top < activeMenu.scrollTop) activeMenu.scrollTop = top;
            else if (bot > activeMenu.scrollTop + activeMenu.clientHeight) {
              activeMenu.scrollTop = bot - activeMenu.clientHeight;
            }
          }
          return;
        }
      }
    }
    const sel = document.activeElement?.tagName === "SELECT" ? document.activeElement : null;
    if (sel && (e.key === "Enter" || e.key === " " || e.key === "ArrowDown")) {
      e.preventDefault();
      openMenuFor(sel);
    }
  });

  window.addEventListener("blur", closeCustomMenu);
  window.addEventListener("resize", closeCustomMenu);
  document.addEventListener(
    "scroll",
    (e) => {
      if (activeMenu && !activeMenu.contains(e.target)) closeCustomMenu();
    },
    true
  );
}
