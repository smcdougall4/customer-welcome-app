import { createExtensionApp } from "@adobe/aio-commerce-lib-admin-ui/web";
import "@react-spectrum/s2/page.css";

import config from "#app.commerce.config";
import { DeliveryHistoryPage } from "#web/pages/delivery-history-page.tsx";

// The customer-grid mass action `welcome_delivery_history` opens `#/delivery-history`.
createExtensionApp({
  metadata: {
    extensionId: config.metadata.id,
  },
  routes: [{ path: "/delivery-history", element: <DeliveryHistoryPage /> }],
});
