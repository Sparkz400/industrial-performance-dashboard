import React from 'react';
import { useAlarmData } from './useAlarmData';
import AlarmDashboardWidgetView from './AlarmDashboardWidgetView';
import type { WidgetConfig } from '@/types';

// Simple container with minimal props
/**
 *
 * @param root0
 * @param root0.config
 */
function AlarmDashboardWidget({ config = {} }: { config?: WidgetConfig }): React.ReactElement {
  const { data, loading, error, acknowledgeAlarm } = useAlarmData();
  const rows = Number(config.rowsPerPage) || 5;

  return (
    <AlarmDashboardWidgetView
      // A new setting starts the table again at its first page with the new size.
      key={rows}
      initialRowsPerPage={rows}
      alarms={data}
      loading={loading}
      error={error}
      onAcknowledge={acknowledgeAlarm}
    />
  );
}

export default AlarmDashboardWidget;
