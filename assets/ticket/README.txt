Images used by the ticket system. The bot uses these files first (they never expire):

  panel-banner.png    top banner of the Order Here panel
  panel-footer.gif    bottom banner of the Order Here panel
  order-banner.png    top banner of the order ticket welcome message
  footer.gif          bottom banner of the welcome and Terms of Service messages
  terms-banner.png    top banner of the Terms of Service message  (NOT included yet - add it here)

If a file is missing, the bot falls back to the Discord links in src/services/ticketPanel.js,
which expire after a day or so.
