// ticketPanel.js — the "Order Here" panel and the Terms of Service message.
// Edit the CONTENT section below to change any text, link or button.
import { existsSync, readFileSync } from 'node:fs';
import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    SeparatorBuilder,
    SectionBuilder,
    SeparatorSpacingSize,
    TextDisplayBuilder,
    ThumbnailBuilder,
} from 'discord.js';

export const TOS_BUTTON_ID = 'ticket_tos';
const ORDER_BUTTON_ID = 'create_ticket'; // keep this: it opens a ticket through the existing system

// ============================== CONTENT ==============================
const COLOR = 0xFEDE00; // yellow side bar

// Banners. If a file with the given name exists in /assets/ticket it is used (permanent),
// otherwise the link is used. Discord links expire after a day or so, so saving the
// images into /assets/ticket is recommended.
const BANNERS = {
    order: {
        file: 'order-banner.png',
        url: 'https://media.discordapp.net/attachments/1571886706167119953/1574419755413012500/meraki_studios_order_here_banner.png?ex=6b176068&is=6b160ee8&hm=f7da86b6c7ec19316c59346f584495ec9d7a9c456cdde1ac82432695c042c0a5&format=webp&quality=lossless&width=1024&height=326',
    },
    // Banners of the public Order Here panel only.
    panelTop: {
        file: 'panel-banner.png',
        url: 'https://media.discordapp.net/attachments/1571886706167119953/1582699803899465819/order_here.png?ex=6b23b38e&is=6b22620e&hm=65eef56e61c0726366fc4c18412a4cf9316604ad333d7cc330e2b85c57ee1876&format=webp&quality=lossless&width=3072&height=976',
    },
    panelFooter: {
        file: 'panel-footer.gif',
        url: 'https://media.discordapp.net/attachments/1571886706167119953/1572110992803111022/meraki_banner_blue_2500x100.gif?ex=6b236975&is=6b2217f5&hm=e486a478706f9c97c0fe3e83fd3b8fb84f4d9f3c2acb429cec8dceead2468cbe',
    },
    terms: {
        file: 'terms-banner.png',
        url: 'https://cdn.discordapp.com/attachments/1571886706167119953/1572153495073726464/meraki_studios_terms_of_service_banner.png?ex=6b17b38a&is=6b16620a&hm=98db6b5b9d7176af4e1fb8537cb9eb71ed6d72a4f3c619158e897661df7006d0',
    },
    footer: {
        file: 'footer.gif',
        url: 'https://media.discordapp.net/attachments/1571886706167119953/1572111175313920061/meraki_banner_black_2500x100.gif?ex=6b178c20&is=6b163aa0&hm=8bfd9a76270aebf351efbbc42561e7f143cddc189626979099a9802fadd65c61',
    },
};

const CART = { id: '1576810038201286656', name: 'cart2' };

const PANEL_TEXT = {
    title: '### <:cart2:1576810038201286656> Order Here',
    description: 'Welcome! We offer a variety of services to help bring your ideas to life.',
    offerHeader: '**What We Offer :**',
    columns: [
        ['Logo Design', 'Banner Design', 'Uniform Design', 'Vehicle Liveries'],
        ['Photography', 'Videography', 'Video Editing'],
        ['Discord Server Setup', 'Custom Discord Bot'],
    ],
};

// Role mentioned in the order ticket welcome message ("so that ... can review your order request").
const ORDER_REVIEW_ROLE_ID = '1572961140332560424';

const LINE = '─'.repeat(40);
const TERMS = [
    ['1. Refund Policy', 'All payments are final and non-refundable. Meraki Studios does not provide refunds under any circumstances.'],
    ['2. Promotional Use', 'By placing an order at Meraki Studios, you agree to allow us to use the assets we create for promotional purposes, including displaying them in our portfolio and other promotional materials.'],
    ['3. Payment Terms', 'Payment must be made once two items have been completed. For orders consisting of two or fewer designs, payment must be made upon completion of all items.'],
    ['4. Price Changes', 'Meraki Studios reserves the right to change its prices at any time.'],
    ['5. Order Issues and Concerns', 'Any issues or concerns regarding your order must be reported before the order is closed. Failure to do so may affect our ability to resolve the issue or provide further assistance.'],
    ['6. Designer Requests', 'You may request a change of designer at any point during your order if you believe the assigned designer has not met the expected level of quality. Requests may be directed to the Owner or a Senior Designer.'],
    ['7. Order Acceptance', 'Server boosting does not guarantee the acceptance of an order. All orders are subject to review and approval by Meraki Studios.'],
    ['8. Order Cancellation and Denial', 'Meraki Studios reserves the right to deny or close any order at any time. Submitting an order does not guarantee its acceptance or completion.'],
];
// =====================================================================

const ASSET_DIR = new URL('../../assets/ticket/', import.meta.url);

/** Returns { url, file } — a local file attachment when available, otherwise the link. */
function loadBanner(banner) {
    const path = new URL(banner.file, ASSET_DIR);
    if (existsSync(path)) {
        return {
            url: `attachment://${banner.file}`,
            file: new AttachmentBuilder(readFileSync(path), { name: banner.file }),
        };
    }
    return { url: banner.url, file: null };
}

const gallery = (url) =>
    new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(url));
const divider = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);

// Approximate glyph widths (1000 = one em) of Discord's text font, used to line the columns up
// with plain text (no code block). Letters not listed fall back to a typical width.
const GLYPH = {
    ' ': 260, '•': 376, '-': 322, '&': 713, '(': 272, ')': 272, '.': 238, ',': 215, "'": 192,
    A: 601, B: 627, C: 621, D: 706, E: 552, F: 502, G: 723, H: 719, I: 252, J: 247, K: 581, L: 513, M: 863,
    N: 721, O: 764, P: 585, Q: 764, R: 594, S: 545, T: 524, U: 719, V: 577, W: 892, X: 538, Y: 528, Z: 576,
    a: 530, b: 595, c: 475, d: 595, e: 549, f: 300, g: 520, h: 590, i: 226, j: 226, k: 484, l: 226, m: 883,
    n: 590, o: 586, p: 595, q: 595, r: 389, s: 466, t: 334, u: 590, v: 459, w: 723, x: 498, y: 459, z: 461,
};
const textWidth = (text) => [...text].reduce((sum, ch) => sum + (GLYPH[ch] ?? 560), 0);
const NBSP = '\u00A0'; // a space that Discord never collapses
const COLUMN_GAP = 3; // spaces between columns

/** Three columns as normal text: each cell is padded with spaces to the width of its column. */
function buildColumns(columns) {
    const cells = columns.map((col) => col.map((item) => `•${NBSP}${item}`));
    const colWidths = cells.map((col) => Math.max(0, ...col.map(textWidth)));
    const space = GLYPH[' '];
    const rows = Math.max(...cells.map((c) => c.length));
    const lines = [];
    for (let r = 0; r < rows; r++) {
        let line = '';
        cells.forEach((col, i) => {
            const cell = col[r] ?? '';
            const target = colWidths[i] + COLUMN_GAP * space;
            const pad = Math.max(1, Math.round((target - textWidth(cell)) / space));
            line += cell + NBSP.repeat(pad);
        });
        lines.push(line.replace(new RegExp(`${NBSP}+$`), ''));
    }
    return lines.join('\n');
}

/** The public panel. */
export function buildPanelPayload() {
    const order = loadBanner(BANNERS.panelTop);
    const footer = loadBanner(BANNERS.panelFooter);

    // Blank line before "What We Offer :", then the three columns as plain text.
    const text = [
        PANEL_TEXT.title,
        PANEL_TEXT.description,
        '',
        PANEL_TEXT.offerHeader,
        buildColumns(PANEL_TEXT.columns),
    ].join('\n');

    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(ORDER_BUTTON_ID)
            .setLabel('Order Here')
            .setEmoji(CART)
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId(TOS_BUTTON_ID)
            .setLabel('Terms of Service')
            .setEmoji({ name: '📄' })
            .setStyle(ButtonStyle.Secondary),
    );

    const container = new ContainerBuilder()
        .setAccentColor(COLOR)
        .addMediaGalleryComponents(gallery(order.url))
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
        .addSeparatorComponents(divider())
        .addActionRowComponents(buttons)
        .addMediaGalleryComponents(gallery(footer.url));

    return {
        components: [container],
        files: [order.file, footer.file].filter(Boolean),
        flags: MessageFlags.IsComponentsV2,
    };
}

/** The Terms of Service message, shown only to the person who clicked. */
export function buildTosPayload() {
    const terms = loadBanner(BANNERS.terms);
    const footer = loadBanner(BANNERS.footer);

    // A divider line sits between the terms, but not after the last one.
    const body = TERMS.map(([heading, text]) => `**${heading}**\n- ${text}`).join(`\n${LINE}\n`);

    const container = new ContainerBuilder()
        .setAccentColor(COLOR)
        .addMediaGalleryComponents(gallery(terms.url))
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### Terms of Service\n${body}`))
        .addMediaGalleryComponents(gallery(footer.url));

    return {
        components: [container],
        files: [terms.file, footer.file].filter(Boolean),
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    };
}

// Set to true if the mentions in the welcome message (the member and the review role) should notify.
const PING_ON_OPEN = false;

/**
 * The one message inside an order ticket: welcome text, order details, and the Claim / Close buttons.
 * Rebuilt whenever the ticket is claimed, unclaimed, closed or reopened.
 */
export function buildOrderWelcomePayload({ user, reason, claimedBy = null, createdAt, closed = false }) {
    const order = loadBanner(BANNERS.order);
    const footer = loadBanner(BANNERS.footer);
    const createdUnix = Math.floor(new Date(createdAt || Date.now()).getTime() / 1000);
    const orderDetails = String(reason || 'No details provided').slice(0, 600);

    const header = new SectionBuilder()
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                '### <:cart2:1576810038201286656> Order Ticket Created\n' +
                    `Thank you ${user.toString()} for choosing <:Meraki_White:1571891184648060979> **Meraki Studios**! ` +
                    'Your order request has been received.',
            ),
        )
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(user.displayAvatarURL({ extension: 'png', size: 256 })));

    const body = [
        'Your order ticket is now open! Please tell us which product or service you wish to purchase ' +
            `and provide as much detail as possible so that <@&${ORDER_REVIEW_ROLE_ID}> can review your order request.`,
        '',
        'A few reminders',
        '- Specify the product or service you want to purchase.',
        '- Include any customization requests, specifications, or references relevant to your order.',
        '- Please avoid sending repeated messages.',
        '- Do not ping the designer repeatedly. Someone from our team will assist you when available.',
        '- Keep all order related discussions within this ticket.',
        '',
        'We appreciate your patience. Thank you!',
        '',
        `**Order Details:** ${orderDetails}`,
        `**Claimed By:** ${claimedBy ? `<@${claimedBy}>` : 'Not claimed'}`,
        `**Created:** <t:${createdUnix}:R>`,
    ].join('\n');

    const container = new ContainerBuilder()
        .setAccentColor(COLOR)
        .addMediaGalleryComponents(gallery(order.url))
        .addSeparatorComponents(divider())
        .addSectionComponents(header)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(body));

    // Buttons sit under a divider. A closed ticket has none (the close message has Reopen / Delete).
    if (!closed) {
        container
            .addSeparatorComponents(divider())
            .addActionRowComponents(
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId('ticket_claim')
                        .setLabel(claimedBy ? 'Claimed' : 'Claim')
                        .setEmoji({ name: '🔓' })
                        .setStyle(claimedBy ? ButtonStyle.Secondary : ButtonStyle.Success)
                        .setDisabled(!!claimedBy),
                    new ButtonBuilder()
                        .setCustomId('ticket_close')
                        .setLabel('Close')
                        .setEmoji({ name: '🔒' })
                        .setStyle(ButtonStyle.Danger),
                ),
            );
    }

    container.addMediaGalleryComponents(gallery(footer.url));

    return {
        components: [container],
        files: [order.file, footer.file].filter(Boolean),
        flags: MessageFlags.IsComponentsV2,
        ...(PING_ON_OPEN ? {} : { allowedMentions: { parse: [] } }),
    };
}
