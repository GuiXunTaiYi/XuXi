import { CalendarClock, Eye, Gauge, Hourglass, Megaphone } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Card, Divided, IconTile, ListRow, Popup, SectionHeader } from '../../components/ui';
import { fmtDate } from '../../lib/format';
import { useStore } from '../../lib/store';
import { ANNOUNCEMENTS, sortedAnnouncements, TEMPLATE_IMPORTANT, type Announcement } from './announcements';
import { ReminderCard } from './PopupCards';
import { AnnouncementPopup } from './PopupHost';

type Preview = { kind: 'announcement'; a: Announcement } | { kind: 'reminder'; card: Omit<Parameters<typeof ReminderCard>[0], 'titleId' | 'onClose'> };

/* Sample content for the template previews: nothing here touches real data. */
const noop = () => {};
const REMINDER_SAMPLES: Array<{ label: string; icon: ReactNode; card: Extract<Preview, { kind: 'reminder' }>['card'] }> = [
  {
    label: '提醒 · 取消截止',
    icon: <Hourglass size={16} />,
    card: {
      icon: <Hourglass size={17} />,
      tone: 'warning',
      eyebrow: '取消截止 · 明天',
      title: 'Cursor Pro 明天是最后取消日',
      detail: '不取消将于 11月29日 续费 $20.00',
      primary: { label: '去取消', onClick: noop },
      secondary: { label: '留用', onClick: noop },
      onSnooze: noop,
      position: '1 / 3',
    },
  },
  {
    label: '提醒 · 续费',
    icon: <CalendarClock size={16} />,
    card: {
      icon: <CalendarClock size={17} />,
      tone: 'neutral',
      eyebrow: '续费 · 3 天后',
      title: 'Claude Max 3 天后续费',
      detail: '12月2日 预计扣款 $100.00',
      primary: { label: '知道了', onClick: noop },
      secondary: { label: '查看订阅', onClick: noop },
      onSnooze: noop,
      position: '2 / 3',
    },
  },
  {
    label: '提醒 · 套餐额度',
    icon: <Gauge size={16} />,
    card: {
      icon: <Gauge size={17} />,
      tone: 'warning',
      eyebrow: '套餐额度 · 本周',
      title: 'ChatGPT Plus 照现在速度明天用完',
      bar: { value: 0.18, tone: 'warning' },
      detail: '本周还剩 18% · 周日 10:00 重置',
      primary: { label: '查看额度', onClick: noop },
      secondary: { label: '知道了', onClick: noop },
      position: '3 / 3',
    },
  },
];

export function AnnouncementsPanel({ header }: { header: ReactNode }) {
  const { setTab } = useStore();
  const [open, setOpen] = useState<Preview | null>(null);
  const titleId = useId();
  const close = () => setOpen(null);
  const list = sortedAnnouncements(ANNOUNCEMENTS);

  return (
    <>
      {header}
      <section>
        <SectionHeader title="历史公告" meta={`${list.length} 条`} />
        <Card>
          {list.length === 0 ? (
            <p className="px-card py-4 text-caption text-fg-3">暂无公告。</p>
          ) : (
            <Divided inset={60}>
              {list.map((a) => (
                <ListRow
                  key={a.id}
                  onClick={() => setOpen({ kind: 'announcement', a })}
                  chevron
                  icon={
                    <IconTile tone={a.kind === 'important' ? 'warning' : 'neutral'}>
                      <Megaphone size={16} />
                    </IconTile>
                  }
                  label={a.title}
                  detail={`${a.kind === 'important' ? '重要' : '新功能'} · ${fmtDate(a.date)}`}
                />
              ))}
            </Divided>
          )}
        </Card>
      </section>

      <section>
        <SectionHeader title="弹窗模板预览" />
        <Card>
          <Divided inset={60}>
            {REMINDER_SAMPLES.map((s) => (
              <ListRow
                key={s.label}
                onClick={() => setOpen({ kind: 'reminder', card: s.card })}
                chevron
                icon={<IconTile>{s.icon}</IconTile>}
                label={s.label}
              />
            ))}
            <ListRow
              onClick={() => setOpen({ kind: 'announcement', a: ANNOUNCEMENTS[0] ?? TEMPLATE_IMPORTANT })}
              chevron
              icon={
                <IconTile>
                  <Eye size={16} />
                </IconTile>
              }
              label="公告 · 新功能"
            />
            <ListRow
              onClick={() => setOpen({ kind: 'announcement', a: TEMPLATE_IMPORTANT })}
              chevron
              icon={
                <IconTile>
                  <Eye size={16} />
                </IconTile>
              }
              label="公告 · 重要通知"
            />
          </Divided>
        </Card>
        <p className="mt-2 px-1 text-micro leading-4 text-fg-3">预览只用示例内容，按钮不会改动任何数据。提醒弹窗在到点时自动出现（应用在前台时代替系统通知）；公告每条只弹一次，且只在当次打开没有提醒时出现。</p>
      </section>

      {open?.kind === 'reminder' && (
        <Popup open onEscape={close} labelledBy={titleId} testId="preview">
          <ReminderCard
            titleId={titleId}
            {...open.card}
            primary={{ ...open.card.primary, onClick: close }}
            secondary={{ ...open.card.secondary, onClick: close }}
            onSnooze={open.card.onSnooze && close}
            onClose={close}
          />
        </Popup>
      )}
      {open?.kind === 'announcement' && (
        <AnnouncementPopup
          a={open.a}
          titleId={titleId}
          onDone={close}
          onGo={(tab, anchor) => {
            if (open.a.id !== TEMPLATE_IMPORTANT.id) setTab(tab, anchor);
          }}
        />
      )}
    </>
  );
}
