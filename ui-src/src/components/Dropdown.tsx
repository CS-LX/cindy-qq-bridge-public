import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

export type DropdownOption<T extends string> = {
  value: T;
  label: string;
  group?: string;
  detail?: string;
  disabled?: boolean;
};

type Position = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

function place(anchor: DOMRect, width: number, height: number, search: boolean): Position | undefined {
  const gutter = 8;
  const gap = 5;
  if (anchor.bottom <= 0 || anchor.top >= height) return;
  const menuWidth = Math.min(Math.max(anchor.width, search ? 320 : 150), width - gutter * 2);
  const left = Math.max(gutter, Math.min(anchor.left, width - menuWidth - gutter));
  const below = height - anchor.bottom - gap - gutter;
  const above = anchor.top - gap - gutter;
  const limit = search ? 370 : 300;
  const up = below < limit && above > below;
  return {left, width:menuWidth, maxHeight:Math.max(0, Math.min(limit, up ? above : below)),
    ...(up ? {bottom:height - anchor.top + gap} : {top:anchor.bottom + gap})};
}

export const hourOptions = Array.from({length:24}, (_, hour) => ({
  value:String(hour), label:String(hour).padStart(2, '0') + ':00',
}));

export function Dropdown<T extends string>({label, value, options, onChange, disabled, search = false, className = ''}: {
  label: string;
  value: T;
  options: readonly DropdownOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  search?: boolean;
  className?: string;
}) {
  const id = useId();
  const listId = id + '-options';
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [position, setPosition] = useState<Position>();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<T>();
  const [typeahead] = useState(() => ({text:'', at:0}));
  const selection = options.find(option => option.value === value);
  const groups = new Map<string, DropdownOption<T>[]>();
  const words = query.trim().toLocaleLowerCase().split(/\s+/u);
  for (const option of options) {
    if (!words.every(word => [option.label, option.group, option.detail].join(' ').toLocaleLowerCase().includes(word))) continue;
    const group = option.group || '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)?.push(option);
  }
  const visible = [...groups.values()].flat();
  const enabled = visible.filter(option => !option.disabled);
  const current = enabled.some(option => option.value === active) ? active : enabled[0]?.value;
  const optionId = (option: T | undefined) => option === undefined ? undefined :
    id + '-option-' + options.findIndex(row => row.value === option);

  function close(focus: boolean) {
    setOpen(false);
    if (focus) trigger.current?.focus({preventScroll:true});
  }

  function show(fromEnd = false) {
    if (!trigger.current || disabled) return;
    const items = options.filter(option => !option.disabled);
    setPosition(place(trigger.current.getBoundingClientRect(), document.documentElement.clientWidth, window.innerHeight, search));
    setQuery('');
    setActive(selection && !selection.disabled ? selection.value : (fromEnd ? items.at(-1) : items[0])?.value);
    typeahead.text = '';
    setOpen(true);
  }

  useLayoutEffect(() => {
    if (open) (search ? input.current : list.current)?.focus({preventScroll:true});
  }, [open, search]);

  useLayoutEffect(() => {
    if (!open || !list.current || current === undefined) return;
    const option = document.getElementById(id + '-option-' + options.findIndex(row => row.value === current));
    if (!option) return;
    const row = option.getBoundingClientRect();
    const bounds = list.current.getBoundingClientRect();
    if (row.top < bounds.top) list.current.scrollTop -= bounds.top - row.top;
    else if (row.bottom > bounds.bottom) list.current.scrollTop += row.bottom - bounds.bottom;
  }, [open, current, id, options]);

  useEffect(() => {
    if (!open) return;
    const anchor = trigger.current;
    let pending = 0;
    const follow = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        const next = anchor?.isConnected
          ? place(anchor.getBoundingClientRect(), document.documentElement.clientWidth, window.innerHeight, search)
          : undefined;
        if (next) setPosition(next);
        else setOpen(false);
      });
    };
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || anchor?.contains(target) || menu.current?.contains(target)) return;
      const wasInMenu = menu.current?.contains(document.activeElement);
      setOpen(false);
      if (wasInMenu) requestAnimationFrame(() => {
        if (document.activeElement === document.body) anchor?.focus({preventScroll:true});
      });
    };
    const observer = new ResizeObserver(follow);
    if (anchor) observer.observe(anchor);
    window.addEventListener('resize', follow);
    window.addEventListener('scroll', follow, true);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      cancelAnimationFrame(pending);
      observer.disconnect();
      window.removeEventListener('resize', follow);
      window.removeEventListener('scroll', follow, true);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [open, search]);

  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  function choose(option: DropdownOption<T> | undefined) {
    if (!option || option.disabled || disabled) return;
    close(true);
    if (option.value !== value) onChange(option.value);
  }

  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const index = enabled.findIndex(option => option.value === current);
    if (event.key === 'Tab') { close(true); return; }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Enter' || (!search && event.key === ' ')) {
      event.preventDefault();
      choose(enabled[index]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(enabled[Math.min(enabled.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.value);
    } else if (!search && (event.key === 'Home' || event.key === 'End')) {
      event.preventDefault();
      setActive((event.key === 'Home' ? enabled[0] : enabled.at(-1))?.value);
    } else if (!search && event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const now = Date.now();
      const letter = event.key.toLocaleLowerCase();
      typeahead.text = now - typeahead.at < 600 && typeahead.text !== letter ? typeahead.text + letter : letter;
      typeahead.at = now;
      const match = [...enabled.slice(index + 1), ...enabled.slice(0, index + 1)]
        .find(option => option.label.toLocaleLowerCase().startsWith(typeahead.text));
      if (match) setActive(match.value);
    }
  }

  function renderOption(option: DropdownOption<T>) {
    return <div key={option.value} id={optionId(option.value)} role="option"
      aria-selected={option.value === value} aria-disabled={option.disabled || undefined}
      className="mac-dropdown-option" data-active={option.value === current}
      onPointerMove={() => { if (!option.disabled && option.value !== current) setActive(option.value); }}
      onClick={() => choose(option)}>
      <span className="mac-dropdown-label">{option.label}{option.detail && <small>{option.detail}</small>}</span>
      {option.value === value && <Check size={15} aria-hidden />}
    </div>;
  }

  return <>
    <button ref={trigger} type="button" className={'mac-input mac-dropdown-trigger ' + className}
      aria-label={label} aria-describedby={id + '-value'} aria-haspopup="listbox" aria-expanded={open}
      aria-controls={open ? listId : undefined}
      disabled={disabled} title={selection?.label}
      onClick={() => open ? close(true) : show()}
      onKeyDown={event => {
        if (open || !['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
        event.preventDefault();
        show(event.key === 'ArrowUp' || event.key === 'End');
      }}>
      <span id={id + '-value'}>{selection?.label || '请选择'}</span><ChevronDown size={15} aria-hidden />
    </button>
    {open && position && createPortal(<div ref={menu} className="mac-dropdown-menu" style={position} onKeyDown={navigate}>
      {search && <div className="mac-dropdown-search">
        <Search size={15} aria-hidden />
        <input ref={input} role="combobox" aria-label="搜索模型" aria-autocomplete="list" aria-expanded="true"
          aria-controls={listId} aria-activedescendant={optionId(current)} placeholder="搜索模型或供应商" value={query}
          onChange={event => { setQuery(event.target.value); setActive(undefined); }} />
      </div>}
      <div ref={list} id={listId} role="listbox" tabIndex={search ? undefined : -1} aria-label={label}
        aria-activedescendant={search ? undefined : optionId(current)} className="mac-dropdown-list">
        {[...groups].map(([group, items]) => group ? <div key={group} role="group" aria-label={group}>
          <div className="mac-dropdown-group" aria-hidden>{group}</div>
          {items.map(renderOption)}
        </div> : items.map(renderOption))}
      </div>
      {!visible.length && <p className="mac-dropdown-empty" role="status">没有匹配项</p>}
    </div>, document.body)}
  </>;
}
