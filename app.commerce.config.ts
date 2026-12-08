export default {
  metadata: {
    id: "customer-welcome-notifier",
    displayName: "Customer Welcome Notifier",
    description: "Reacts to new customer registrations and simulates notifying an external welcome service with the customer's email and creation timestamp.",
    version: "1.0.0",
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
            fields: [{ name: "email" }, { name: "created_at" }, { name: "updated_at" }],
            runtimeActions: ["welcome-notifications/handle-customer-registered"],
          },
        ],
      },
    ],
  },
};
