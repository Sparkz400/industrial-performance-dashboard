import { expect, it } from 'vitest';
import { useNotificationStore } from '../useNotificationStore';

it('counts only unread notifications that are still kept', () => {
  const { addNotification, markAllAsRead } = useNotificationStore.getState();
  for (let i = 0; i < 150; i++)
    addNotification({
      type: 'alarm',
      severity: 'medium',
      title: `Alarm ${i}`,
      message: 'fixture',
      timestamp: new Date(),
      source: 'fixture',
    });
  expect(useNotificationStore.getState().notifications).toHaveLength(100);
  expect(useNotificationStore.getState().unreadCount).toBe(100);
  markAllAsRead();
  expect(useNotificationStore.getState().unreadCount).toBe(0);
});
