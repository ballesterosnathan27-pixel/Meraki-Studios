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
    SeparatorSpacingSize,
    TextDisplayBuilder,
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

/** Three side-by-side columns (a code block is the only way to line text up in Discord). */
function buildColumns(columns) {
    const rows = Math.max(...columns.map((c) => c.length));
    const widths = columns.map((c) => Math.max(...c.map((item) => item.length + 2)) + 2);
    const lines = [];
    for (let r = 0; r < rows; r++) {
        lines.push(
            columns
                .map((c, i) => (c[r] ? `• ${c[r]}` : '').padEnd(widths[i], ' '))
                .join('')
                .trimEnd(),
        );
    }
    return `\`\`\`\n${lines.join('\n')}\n\`\`\``;
}

/** The public panel. */
export function buildPanelPayload() {
    const order = loadBanner(BANNERS.order);
    const footer = loadBanner(BANNERS.footer);

    const text = [PANEL_TEXT.title, PANEL_TEXT.description, PANEL_TEXT.offerHeader].join('\n');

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
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(text),
            new TextDisplayBuilder().setContent(buildColumns(PANEL_TEXT.columns)),
        )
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
