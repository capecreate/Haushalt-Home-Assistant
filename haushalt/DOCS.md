# Configure Haushalt

Enter the two distinct Home Assistant user IDs in `andi_user_id` and `elli_user_id`. Use the IDs of the user accounts, not the IDs of person entities. Find them in the [Home Assistant users page](/config/users) by opening each account. Set `andi_label` and `elli_label` to the names you want to display. Save and restart the app, then open its web interface or enable **Show in sidebar**.

The app starts with an empty household and stores its database under `/data`. Include the app in Home Assistant backups. Calendar and task reminder preferences are stored per account. Mobile push delivery is a future option.
