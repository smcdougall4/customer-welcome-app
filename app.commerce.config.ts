export default {
  metadata: {
    id: "customer-welcome-notifier",
    displayName: "Customer Welcome Notifier",
    description: "Reacts to new customer registrations and simulates notifying an external welcome service with the customer's email and creation timestamp.",
    version: "1.1.1",
  },
  eventing: {
    commerce: [
      {
        provider: {
          label: "Customer Welcome Events",
          description: "Receives committed customer saves for welcome notifications.",
        },
        events: [
          {
            name: "observer.customer_save_commit_after",
            label: "Customer Saved",
            description: "A customer record was committed, the handler processes only new accounts.",
            fields: [{ name: "entity_id" }, { name: "email" }, { name: "created_at" }, { name: "updated_at" }],
            runtimeActions: ["welcome-notifications/handle-customer-registered"],
          },
        ],
      },
    ],
  },
  adminUi: {
    customer: {
      massActions: [
        {
          type: "view",
          id: "welcome_delivery_history",
          label: "Welcome delivery history",
          title: "Welcome delivery history",
          description: "Shows welcome delivery attempts for one selected customer.",
          path: "#/delivery-history",
          selectionLimit: 1,
          aclProtected: true,
        },
      ],
    },
  },
  installation: {
    customInstallationSteps: [
      {
        name: "Create welcome delivery history storage",
        description: "Creates the welcome-delivery-history collection and its indexes in App Builder Database Storage.",
        script: "./scripts/setup-delivery-history.js",
      },
    ],
  },
};
