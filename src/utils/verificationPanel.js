// verificationPanel.js
// One shared place that builds the verification panel (banner on top, title, text, button).
// verification.js and the dashboard both use this, so every setting is always applied.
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
import { botConfig, getColor } from '../config/bot.js';

export const DEFAULT_TITLE = 'Server Verification';

// Banners used on the panel. If a file with the given name exists in /assets/verification it is used
// (permanent). Otherwise the link is used, but Discord links expire after a day or so, so saving the
// two images into /assets/verification is recommended.
// These always apply: the banner / footer image saved in the verification settings are not used.
const BANNERS = {
    top: {
        file: 'verification-banner.png',
        url: 'https://media.discordapp.net/attachments/1571886706167119953/1582680543588524072/Your_paragraph_text_1.png?ex=6b23a19e&is=6b22501e&hm=1faa54679adcf0cc68b5cc62399187e62da4f11459b7b232ecd22115ab57e4f3&format=webp&quality=lossless&width=3072&height=976',
    },
    footer: {
        file: 'verification-footer.gif',
        url: 'https://media.discordapp.net/attachments/1571886706167119953/1572110992803111022/meraki_banner_blue_2500x100.gif?ex=6b236975&is=6b2217f5&hm=e486a478706f9c97c0fe3e83fd3b8fb84f4d9f3c2acb429cec8dceead2468cbe',
    },
};

const ASSET_DIR = new URL('../../assets/verification/', import.meta.url);

/** Returns { url, file }: a local file attachment when it exists, otherwise the link. */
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

export function isValidBannerUrl(value) {
    if (typeof value !== 'string') return false;
    try {
        const url = new URL(value.trim());
        return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
        return false;
    }
}

/** Makes a title safe to show: one line, trimmed, never empty. */
export function cleanTitle(value) {
    const cleaned = String(value ?? '').replace(/\s+/g, ' ').trim();
    return cleaned || DEFAULT_TITLE;
}

/**
 * Returns the payload for channel.send() or message.edit().
 * Layout (top to bottom): banner image, line, title, message text, verify button, footer image.
 * Pass { forEdit: true } when editing an older panel that used the previous embed style.
 */
export function buildVerificationPanel(cfg = {}, { forEdit = false } = {}) {
    const container = new ContainerBuilder().setAccentColor(getColor('success'));

    const top = loadBanner(BANNERS.top);
    const footer = loadBanner(BANNERS.footer);

    // 1) Banner image on top, with a thin line under it
    container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(top.url)),
    );
    container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );

    const title = cleanTitle(cfg.title);
    const message = cfg.message || botConfig.verification.defaultMessage;
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### ${title}\n${message}`),
    );

    // 2) A thin line before the button
    container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );

    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('verify_user')
                .setLabel(cfg.buttonText || botConfig.verification.defaultButtonText)
                .setStyle(ButtonStyle.Success)
                .setEmoji('✅'),
        ),
    );

    // 3) Footer image after the button
    container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small),
    );
    container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(footer.url)),
    );

    const payload = {
        components: [container],
        files: [top.file, footer.file].filter(Boolean),
        flags: MessageFlags.IsComponentsV2,
    };

    // An older panel was a normal embed message; clear the old embed/text when editing it.
    if (forEdit) {
        payload.content = null;
        payload.embeds = [];
        payload.attachments = []; // replace the old attachments with the current files
    }

    return payload;
}
