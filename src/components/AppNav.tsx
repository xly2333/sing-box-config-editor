import React from 'react';
import { Code2, Globe, LayoutDashboard, SlidersHorizontal, Split } from 'lucide-react';

export type TabId = 'overview' | 'rules' | 'providers' | 'features' | 'code';

export const NAV_TABS: Array<{
  id: TabId;
  label: string;
  labelEn: string;
  Icon: React.FC<{ className?: string; strokeWidth?: number }>;
}> = [
  { id: 'overview', label: '总览', labelEn: 'Overview', Icon: LayoutDashboard },
  { id: 'rules', label: '分流', labelEn: 'Routing', Icon: Split },
  { id: 'providers', label: '节点订阅', labelEn: 'Proxies', Icon: Globe },
  { id: 'features', label: '特性', labelEn: 'Features', Icon: SlidersHorizontal },
  { id: 'code', label: '源码', labelEn: 'Code', Icon: Code2 }
];

interface Props {
  tab: TabId;
  lang: 'zh' | 'en';
  errCount: number;
  variant: 'sidebar' | 'bottom';
  onSelect: (id: TabId) => void;
}

export const AppNav: React.FC<Props> = ({ tab, lang, errCount, variant, onSelect }) => {
  const buttons = NAV_TABS.map(({ id, label, labelEn, Icon }) => (
    <button
      key={id}
      className={`nav-btn ${tab === id ? 'active' : ''}`}
      aria-current={tab === id ? 'page' : undefined}
      onClick={() => onSelect(id)}
    >
      <Icon className="ico" strokeWidth={1.75} />
      <span>{lang === 'en' ? labelEn : label}</span>
      {id === 'overview' && errCount > 0 && <span className="nav-badge">{errCount}</span>}
    </button>
  ));

  if (variant === 'sidebar') {
    return <aside className="sidebar">{buttons}</aside>;
  }
  return <nav className="bottom-nav">{buttons}</nav>;
};
