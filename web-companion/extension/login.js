// Runs only in the extension's isolated world on an already verified WebK
// login page. No key listeners on Telegram, no reads of input values or storage.
// The NAS desktop is never given a key event, pointer, clipboard or command.
(() => {
  'use strict';
  globalThis.csEndLogin?.();
  let session = null;
  const edits = 'input:not([type]),input:is([type=text],[type=tel],[type=number],[type=password],[type=email],[type=search]),textarea,[contenteditable=true]';
  const visible = element => {
    const b = element.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && b.right > 0 && b.bottom > 0 && b.left < innerWidth &&
      b.top < innerHeight && getComputedStyle(element).visibility === 'visible';
  };
  function surface() {
    if (location.href !== 'https://web.telegram.org/k/' || document.visibilityState !== 'visible' ||
        !document.hasFocus() || window.top !== window || devicePixelRatio !== 1) return;
    const roots = document.querySelectorAll('#auth-pages');
    if (roots.length !== 1 || !visible(roots[0])) return;
    const root = roots[0];
    if ([...document.querySelectorAll('#column-left,#column-center .chat.active')].some(visible)) return;
    if (![...root.querySelectorAll('canvas,svg,' + edits)].some(visible)) return;
    // The dedicated desktop has a fixed, physical pixel size. Never target
    // the tab strip, address bar, other windows or browser dialogs.
    const left = Math.max(0,screenX + Math.floor((outerWidth-innerWidth)/2));
    const top = Math.max(0,screenY + outerHeight - innerHeight - Math.floor((outerWidth-innerWidth)/2));
    if (innerWidth < 480 || innerHeight < 400 || left + innerWidth > 800 || top + innerHeight > 780) return;
    return {root,rect:[left,top,innerWidth,innerHeight]};
  }

  function clearTarget() {
    if (!session?.target) return;
    session.target.el.removeEventListener('blur',clearTarget);
    session.target = null;
  }
  globalThis.csEndLogin = id => {
    if (!session || id && session.id !== id) return;
    clearTarget();
    clearTimeout(session.expiry);
    session.pair.secretKey.fill(0);
    session = null;
  };
  globalThis.csBeginLogin = id => {
    globalThis.csEndLogin();
    const area = surface();
    if (!area) return null;
    const pair = nacl.box.keyPair();
    session = {id,pair,seq:0,rect:area.rect,expiry:setTimeout(()=>globalThis.csEndLogin(id),305000)};
    const key = Array.from(pair.publicKey,b=>b.toString(16).padStart(2,'0')).join('');
    return {key,rect:area.rect};
  };

  function apply(root, [op, x, y, dy]) {
    if (op === 'tap') clearTarget();
    if (op === 'tap' || op === 'scroll') {
      if (![x,y].every(Number.isInteger) || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return;
      const hit = document.elementFromPoint(x,y);
      if (!hit || !root.contains(hit) || hit.closest('a[href],iframe,object,embed,input[type=file],[inert]')) return;
      if (op === 'scroll') {
        if (!Number.isInteger(dy) || Math.abs(dy) > 500) return;
        for (let el=hit; el && root.contains(el); el=el.parentElement) {
          if (el.scrollHeight > el.clientHeight && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) {
            el.scrollBy(0,dy);
            return;
          }
        }
        return;
      }
      // WebK acts on mousedown for country selection, the dropdown arrow
      // and outside dismissal. Keep the original hit even when the popup
      // closes, so a button revealed underneath cannot receive this tap.
      const target = hit.closest('button,[role=button]') || hit.closest('svg')?.parentElement || hit;
      if (!root.contains(target) || target.disabled) return;
      const mouse = type => hit.dispatchEvent(new MouseEvent(type,{
        bubbles:true,cancelable:true,view:window,clientX:x,clientY:y,button:0,
        buttons:type === 'mousedown' ? 1 : 0,
      }));
      const focus = mouse('mousedown');
      if (!root.contains(hit) || surface()?.root !== root) return;
      const edit = hit.closest(edits);
      if (focus && edit && root.contains(edit) && !edit.disabled) {
        edit.focus({preventScroll:true});
        if (edit.isContentEditable) {
          const caret = document.caretRangeFromPoint?.(x,y);
          if (caret && edit.contains(caret.startContainer)) {
            const s = getSelection();
            s.removeAllRanges();
            s.addRange(caret);
          }
        }
      }
      if (!root.contains(hit) || surface()?.root !== root) return;
      mouse('mouseup');
      if (surface()?.root === root && root.contains(target) && !target.disabled &&
          !target.closest('a[href],iframe,object,embed,input[type=file],[inert]')) target.click?.();
      if (edit && document.activeElement === edit && root.contains(edit) && visible(edit) &&
          !edit.disabled && !edit.readOnly && surface()?.root === root) {
        session.target = {el:edit,root,kind:edit.type,seq:session.seq};
        edit.addEventListener('blur',clearTarget,{once:true});
      }
      return;
    }
    // Allow edits only to the visible field that the user has focused.
    // Never synthesize system shortcuts or let input escape this document.
    const el = document.activeElement;
    if (!el?.matches(edits) || !root.contains(el) || !visible(el) || el.disabled || el.readOnly) return;
    const b = el.getBoundingClientRect();
    if (!el.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))) return;
    if (op === 'paste') {
      // A delayed paste must never land in an auto-focused next step, even
      // when both steps use the same WebK document and login container.
      const target = session.target;
      if (!target || target.el !== el || target.root !== root || target.kind !== el.type ||
          target.seq !== y || dy !== (el.type === 'password' ? 'p' : 'e')) return;
    }
    // WebK filters the country menu on keyup. The filter only needs the
    // notification, so don't copy typed data into another event.
    const filter = () => {
      if (document.activeElement === el && root.contains(el) &&
          el.matches('[role=combobox][aria-expanded=true]') && surface()?.root === root)
        el.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,key:'Unidentified'}));
    };
    if ((op === 'text' || op === 'paste') && typeof x === 'string' && x.length <= 96 &&
        !/[\x00-\x1f\x7f\u2028\u2029]/.test(x)) {
      document.execCommand('insertText',false,x);
      filter();
    } else if (op === 'key') {
      if (x === 'Backspace' || x === 'Delete') {
        document.execCommand(x === 'Delete' ? 'forwardDelete' : 'delete');
        filter();
      } else if (x === 'Select') {
        if (el.isContentEditable) getSelection().selectAllChildren(el);
        else el.select?.();
      } else if (x === 'Enter') {
        el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,
          which:13,bubbles:true,cancelable:true}));
      } else if (x === 'ArrowLeft' || x === 'ArrowRight') {
        const left = x === 'ArrowLeft';
        if (el.isContentEditable) getSelection().modify('move',left?'backward':'forward','character');
        else if (el.selectionStart != null) {
          const at = left ? Math.max(0,el.selectionStart-1) : el.selectionEnd+1;
          el.setSelectionRange(at,at);
        }
      }
    }
  }

  // A frame challenge must be answered from this exact isolated document,
  // with the same foreground login surface and crop as when the view opened.
  function current(id) {
    if (!session || id !== session.id) return;
    const area = surface();
    if (!area || area.rect.some((v,i)=>v !== session.rect[i])) return globalThis.csEndLogin(id);
    return area;
  }
  globalThis.csLoginSurface = id => !!current(id);
  globalThis.csLoginEvent = (id,box) => {
    const area = current(id);
    if (!area) return;
    let plain;
    try {
      const packet = Uint8Array.from(atob(box),c=>c.charCodeAt(0));
      if (packet.length !== 200) return;
      const peer = packet.subarray(0,32);
      if (session.peer && !nacl.verify(peer,session.peer)) return;
      plain = nacl.box.open(packet.subarray(56),packet.subarray(32,56),peer,session.pair.secretKey);
      if (!plain) return;
      const [seq,...action] = JSON.parse(new TextDecoder().decode(plain));
      if (seq !== session.seq+1) return;
      session.seq = seq;
      session.peer ||= peer.slice();
      apply(area.root,action);
      return true;
    } catch { /* Drop invalid inputs, never return or log their contents. */ }
    finally { if (plain) plain.fill(0); }
  };
})();
