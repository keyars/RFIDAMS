import React from 'react';

interface CardProps extends React.HTMLAttributes<HTMLElement> {
  as?: 'section' | 'div' | 'article';
  padding?: 'default' | 'compact' | 'none';
}

export function Card({
  as = 'section',
  padding = 'default',
  style,
  children,
  ...rest
}: CardProps) {
  const padValue =
    padding === 'none' ? 0 : padding === 'compact' ? '16px' : 'var(--sp-card)';

  const Tag = as;
  return (
    <Tag
      style={{
        background: 'var(--c-card)',
        border: '1px solid var(--c-border)',
        borderRadius: 'var(--r-card)',
        padding: padValue,
        ...style,
      }}
      {...rest}
    >
      {children}
    </Tag>
  );
}
