export interface ContactValidationResult {
  valid: boolean;
  normalized: string;
  error?: string;
}

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'tempmail.com',
  'temp-mail.org',
  'temp-mail.io',
  'guerrillamail.com',
  'guerrillamail.net',
  'guerrillamail.org',
  'sharklasers.com',
  'grr.la',
  '10minutemail.com',
  '10minutemail.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
  'trashmail.com',
  'trashmail.net',
  'fakeinbox.com',
  'getnada.com',
  'dispostable.com',
  'mohmal.com',
  'maildrop.cc',
  'throwawaymail.com',
  'burnermail.io',
  'mintemail.com',
  'mytemp.email',
  'emailondeck.com',
  'tempail.com',
  'tempr.email',
  'discard.email',
  'spamgourmet.com',
  'mailnesia.com',
  'mailsac.com',
  'inboxbear.com',
  'dropmail.me',
  'moakt.com',
  'tempmailo.com',
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'test.org',
  'fake.com',
  'dummy.com',
  'invalid.com',
  'localhost',
]);

const TYPO_DOMAIN_SUGGESTIONS: Record<string, string> = {
  'gmal.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmaill.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.cm': 'gmail.com',
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'yhoo.com': 'yahoo.com',
  'hotmal.com': 'hotmail.com',
  'hotmial.com': 'hotmail.com',
  'outlok.com': 'outlook.com',
  'outloo.com': 'outlook.com',
  'icloud.co': 'icloud.com',
};

const BLOCKED_LOCAL_PARTS = new Set([
  'test',
  'testing',
  'fake',
  'dummy',
  'bot',
  'spam',
  'noreply',
  'no-reply',
  'asdf',
  'qwerty',
  '1234',
  '12345',
  '123456',
  '123456789',
  'abcdef',
  'sample',
  'demo',
  'temp',
  'null',
  'none',
]);

const KNOWN_DUMMY_PHONES = new Set([
  '9999999999',
  '8888888888',
  '7777777777',
  '6666666666',
  '9876543210',
  '9876543211',
  '9123456789',
  '9000000000',
  '8000000000',
  '7000000000',
  '6000000000',
  '6789012345',
  '7890123456',
  '8901234567',
]);

export function validateHumanEmail(rawEmail: string): ContactValidationResult {
  const normalized = String(rawEmail || '').trim().toLowerCase();

  if (!normalized) {
    return { valid: false, normalized, error: 'Email address is required.' };
  }

  if (normalized.length > 254 || /\s/.test(normalized)) {
    return { valid: false, normalized, error: 'Enter a valid email address without spaces.' };
  }

  const atParts = normalized.split('@');
  if (atParts.length !== 2) {
    return { valid: false, normalized, error: 'Enter a valid email address (example@gmail.com).' };
  }

  const [localPart, domain] = atParts;

  if (!localPart || localPart.length < 2 || localPart.length > 64) {
    return { valid: false, normalized, error: 'Email username must be 2 to 64 characters long.' };
  }

  if (
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..') ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(localPart)
  ) {
    return { valid: false, normalized, error: 'Email username contains invalid characters.' };
  }

  const strippedLocal = localPart.replace(/[._+-]/g, '');
  if (BLOCKED_LOCAL_PARTS.has(localPart) || BLOCKED_LOCAL_PARTS.has(strippedLocal)) {
    return {
      valid: false,
      normalized,
      error: 'Test, dummy, or bot email addresses are not allowed. Use your personal email.',
    };
  }

  // Reject single repeated characters like aaaaa@gmail.com
  if (strippedLocal.length >= 3 && /^([a-z0-9])\1+$/.test(strippedLocal)) {
    return {
      valid: false,
      normalized,
      error: 'Please enter a genuine personal email address.',
    };
  }

  if (
    !domain ||
    domain.length > 253 ||
    domain.startsWith('.') ||
    domain.endsWith('.') ||
    domain.includes('..') ||
    !domain.includes('.')
  ) {
    return { valid: false, normalized, error: 'Enter a valid email domain (e.g. gmail.com).' };
  }

  const domainLabels = domain.split('.');
  const tld = domainLabels[domainLabels.length - 1];
  if (
    domainLabels.some((lbl) => !/^[a-z0-9-]+$/.test(lbl) || lbl.startsWith('-') || lbl.endsWith('-')) ||
    !/^[a-z]{2,24}$/.test(tld)
  ) {
    return { valid: false, normalized, error: 'Email domain format is invalid.' };
  }

  if (TYPO_DOMAIN_SUGGESTIONS[domain]) {
    return {
      valid: false,
      normalized,
      error: `Did you mean @${TYPO_DOMAIN_SUGGESTIONS[domain]}? Check your email domain spelling.`,
    };
  }

  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return {
      valid: false,
      normalized,
      error: 'Temporary or disposable email addresses are blocked. Use a real active email.',
    };
  }

  return { valid: true, normalized };
}

export function normalizeIndianPhone(rawPhone: string): string {
  let digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  return digits;
}

export function validateHumanPhone(rawPhone: string): ContactValidationResult {
  const normalized = normalizeIndianPhone(rawPhone);

  if (!normalized) {
    return { valid: false, normalized, error: 'Mobile number is required.' };
  }

  if (!/^[6-9]\d{9}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Enter a valid active 10-digit Indian mobile number starting with 6, 7, 8, or 9.',
    };
  }

  if (KNOWN_DUMMY_PHONES.has(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Fake or dummy mobile numbers are not allowed. Enter your active number.',
    };
  }

  // Block all identical digits or >= 7 consecutive identical digits
  if (/(\d)\1{6,}/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Repeated digit patterns are not valid mobile numbers.',
    };
  }

  // Block 2-digit alternating patterns like 9898989898 or 9090909090
  if (/^(\d{2})\1{4}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Please enter a real active mobile number.',
    };
  }

  // Block strictly ascending or descending sequences
  const ascending = '01234567890123456789';
  const descending = '98765432109876543210';
  if (ascending.includes(normalized) || descending.includes(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Sequential numbers are not valid mobile numbers.',
    };
  }

  // Require at least 3 distinct digits across the 10-digit number
  const uniqueDigits = new Set(normalized.split('')).size;
  if (uniqueDigits <= 2) {
    return {
      valid: false,
      normalized,
      error: 'Please enter a genuine active mobile number.',
    };
  }

  return { valid: true, normalized };
}
