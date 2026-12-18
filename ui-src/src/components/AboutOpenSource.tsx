import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Copy } from 'lucide-react';
import { version } from '../../../ghost.json';
import { MacButton, SectionTitle } from './ui';

import { ReleaseAnnouncements } from './ReleaseAnnouncements';

const repository = 'https://github.com/Rinorsi-xd/cindy-qq-bridge-public';
const links = [
  { label: 'GitHub 仓库', text: 'Rinorsi-xd/cindy-qq-bridge-public', href: repository },
  { label: 'MIT 许可证', text: 'MIT 许可证', href: repository + '/blob/main/LICENSE' },
  { label: '问题反馈', text: '问题反馈', href: repository + '/issues' },
];

export function AboutOpenSource({showAnnouncements=false}:{showAnnouncements?:boolean}) {
  const [copied, setCopied] = useState('');
  const [manualLink, setManualLink] = useState('');
  const input = useRef<HTMLInputElement>(null);

  function selectLink() {
    input.current?.focus();
    input.current?.select();
  }

  useEffect(() => {
    if (manualLink) selectLink();
  }, [manualLink]);

  async function copyLink(label: string, href: string) {
    try {
      await navigator.clipboard.writeText(href);
      setCopied(label + '链接已复制');
      setManualLink('');
    } catch {
      setCopied('');
      if (manualLink === href) selectLink();
      else setManualLink(href);
    }
  }

  return (
    <section aria-label="关于与开源">
      <SectionTitle title="关于与开源" />
      <div className="mac-inset-group px-3.5 py-3 text-[12px]">
        <div className="flex flex-wrap items-baseline gap-x-2 text-[var(--c-ink-2)]">
          <span>本机插件版本</span>
          <code className="font-medium text-[var(--c-ink)]">{version}</code>
        </div>
        {showAnnouncements&&<div className="mt-2"><ReleaseAnnouncements /></div>}
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {links.map(({ label, text, href }) => (
            <li className="flex min-w-0 max-w-full items-center gap-1" key={href}>
              <a
                className="flex min-w-0 items-center gap-1 rounded px-1 py-1 text-[var(--c-blue)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--c-blue)]"
                href={href}
                rel="noreferrer"
                aria-label={label === 'GitHub 仓库' ? label + ' ' + text : label}
              >
                <span className="[overflow-wrap:anywhere]">{text}</span>
                <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden="true" />
              </a>
              <MacButton
                variant="ghost"
                size="sm"
                className="shrink-0 !px-1.5 focus-visible:outline-2 focus-visible:outline-[var(--c-blue)]"
                aria-label={'复制' + label + '链接'}
                onClick={() => void copyLink(label, href)}
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              </MacButton>
            </li>
          ))}
        </ul>
        <span className="sr-only" role="status">{copied}</span>
        {manualLink && (
          <label className="mt-2 flex flex-col gap-1 text-[var(--c-ink-2)]">
            剪贴板不可用，按 Ctrl+C 复制已选链接
            <input className="mac-input min-w-0" type="url" ref={input} value={manualLink} readOnly />
          </label>
        )}
      </div>
    </section>
  );
}
