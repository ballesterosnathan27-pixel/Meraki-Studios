import { handleCaptchaModal, CAPTCHA_MODAL_ID } from '../../../handlers/verificationButtons.js';

export default {
    name: CAPTCHA_MODAL_ID,
    execute: handleCaptchaModal,
};
