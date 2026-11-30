import { handleStickyModal, STICKY_MODAL_ID } from '../../../services/stickySetupService.js';

export default {
    name: STICKY_MODAL_ID,
    execute: handleStickyModal,
};
