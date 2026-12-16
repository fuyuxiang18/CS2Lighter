import React, { type ReactNode } from 'react';
import { Content } from 'csdm/ui/components/content';
export function HabitsLayout({
  title,
  identity,
  children,
}: {
  title: ReactNode;
  identity: ReactNode;
  children: ReactNode;
}) {
  return (
    <Content>
      <main data-review="review-layout" className="flex min-w-0 flex-col gap-16 px-4 pt-4 pb-32 text-gray-900 lg:px-16">
        <header className="flex flex-wrap items-center justify-between gap-12">
          <h1 className="text-title font-semibold">{title}</h1>
          {identity}
        </header>
        {children}
      </main>
    </Content>
  );
}

export function HabitsPanel({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section
      data-review="review-panel"
      className="flex min-w-0 flex-col gap-16 rounded-12 border border-gray-300 bg-gray-100 p-20"
    >
      <h2 className="text-subtitle font-semibold">{title}</h2>
      {children}
    </section>
  );
}
