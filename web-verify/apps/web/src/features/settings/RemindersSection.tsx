import { buildIcsCalendar, planCalendarEvents } from '@subpulse/core';
import { BellRing, CalendarPlus, Send } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { Card, Divided, IconTile, ListRow, Toggle } from '../../components/ui';
import { downloadText } from '../../lib/download';
import { showSystemNotification, useNotificationPref } from '../../lib/notifications';
import { useLiveSubscriptions } from '../../lib/selectors';
import { useStore } from '../../lib/store';

const SUPPORT_TEXT = {
  unsupported: '此浏览器不支持系统通知，请用日历导出',
  denied: '通知权限被浏览器拒绝，可在浏览器的网站设置中重新允许',
  default: '开启后，SubPulse 打开时（含后台标签页）按时提醒',
  granted: '开启后，SubPulse 打开时（含后台标签页）按时提醒',
} as const;

/** The reminders panel; `header` is the settings panel header (back button + title). */
export function RemindersSection({ header }: { header: ReactNode }) {
  const { data, nowMs, today, toast } = useStore();
  const live = useLiveSubscriptions();
  const notify = useNotificationPref();
  const opts = useMemo(() => ({ subscriptions: live, terms: data.terms, nowUtc: nowMs, todayLocalDate: today }), [live, data.terms, nowMs, today]);
  const events = useMemo(() => planCalendarEvents(opts), [opts]);
  const alarms = events.reduce((n, e) => n + e.alarmOffsetsDays.length, 0);

  const exportCalendar = () => {
    downloadText(`subpulse-reminders-${today}.ics`, buildIcsCalendar(opts), 'text/calendar;charset=utf-8');
    toast(`已导出 ${events.length} 个日期到日历文件`, 'positive');
  };

  const onToggle = async (on: boolean) => {
    if (!on) {
      notify.disable();
      return;
    }
    const result = await notify.enable();
    if (result === 'granted') toast('已开启系统通知', 'positive');
    else if (result === 'denied') toast('浏览器拒绝了通知权限', 'danger');
    else if (result === 'unsupported') toast('此浏览器不支持系统通知', 'danger');
  };

  return (
    <>
      {header}
      <section>
        <Card>
          <Divided inset={60}>
            <div className="flex items-center gap-3 px-card py-2.5">
              <IconTile>
                <BellRing size={16} />
              </IconTile>
              <div className="min-w-0 flex-1">
                <Toggle
                  checked={notify.active}
                  onChange={(v) => void onToggle(v)}
                  label="系统通知"
                  description={notify.active ? '已开启 · 续费提醒按时发出（重新打开会补发 24 小时内的）；套餐额度快用完时也会提醒' : SUPPORT_TEXT[notify.support]}
                />
              </div>
            </div>
            {notify.active && (
              <ListRow
                onClick={() => void showSystemNotification('SubPulse 测试通知', '提醒会以这种方式出现。', 'subpulse-test')}
                icon={
                  <IconTile>
                    <Send size={16} />
                  </IconTile>
                }
                label="发送测试通知"
              />
            )}
            <ListRow
              onClick={exportCalendar}
              icon={
                <IconTile>
                  <CalendarPlus size={16} />
                </IconTile>
              }
              label="导出到日历（.ics）"
              detail={events.length > 0 ? `${events.length} 个日期 · ${alarms} 个提前提醒 · 应用关闭时也会提醒` : '暂无需要提醒的日期'}
            />
          </Divided>
        </Card>
        <p className="mt-2 px-1 text-micro leading-4 text-fg-3">
          网页在完全关闭后无法自行推送。要可靠提醒，请把日历文件导入系统日历；价格或日期变化后重新导出，同一日期会被更新而不是重复添加。
        </p>
      </section>
    </>
  );
}
