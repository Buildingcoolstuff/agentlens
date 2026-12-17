import { z } from 'zod';
import { createHttpUrlSchema, isHttpOrHttpsUrl, isValidIsoCalendarDate } from './utils.js';

export const WIKIDATA_URI_REGEX = /^https?:\/\/(?:www\.)?wikidata\.org\/(?:entity|wiki)\/Q\d+$/;
export const WIKIPEDIA_URI_REGEX = /^https?:\/\/[a-z0-9_-]+\.wikipedia\.org\/wiki\/.+$/;

const RECOGNIZED_AUTHORITY_DOMAINS = [
  'crunchbase.com',
  'github.com',
  'linkedin.com',
  'x.com',
  'twitter.com',
  'youtube.com',
  'facebook.com',
  'instagram.com',
];

export const ReplacesEntitySchema = z.object({
  previousName: z.string().min(1, 'Previous name cannot be empty'),
  retiredDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be an ISO 8601 date (YYYY-MM-DD)')
    .refine(isValidIsoCalendarDate, { message: 'retiredDate must be a valid calendar date' }),
  reason: z.string().min(5, 'Reason must be at least 5 characters'),
  disambiguationNotice: z.string().min(10, 'Notice must be at least 10 characters explaining historical identity transition'),
});

export type ReplacesEntity = z.infer<typeof ReplacesEntitySchema>;

export const SameAsUrlSchema = z
  .string()
  .url('Must be a valid URL')
  .refine((val) => {
    if (!isHttpOrHttpsUrl(val)) return false;
    if (WIKIDATA_URI_REGEX.test(val) || WIKIPEDIA_URI_REGEX.test(val)) {
      return true;
    }
    const hostname = new URL(val).hostname.toLowerCase().replace(/\.+$/, '');
    return RECOGNIZED_AUTHORITY_DOMAINS.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
    );
  }, {
    message: 'Authority URL must use https/http and belong to a recognized entity registry (Wikidata, Wikipedia, Crunchbase, GitHub, or official social profile)',
  });

export const EntityIdentitySchema = z.object({
  id: createHttpUrlSchema('id must be a canonical http:// or https:// URI (e.g. https://example.com/#organization)'),
  name: z.string().min(1, 'Entity name is required'),
  legalName: z.string().min(1, 'Legal name is required'),
  url: createHttpUrlSchema('Official HTTP/HTTPS URL is required'),
  logo: createHttpUrlSchema('Logo HTTP/HTTPS URL is required'),
  foundingDate: z.string().regex(/^\d{4}(-\d{2}-\d{2})?$/, 'Founding date must be YYYY or YYYY-MM-DD'),
  countryOfOrigin: z.string().length(2, 'Country of origin must be an ISO 3166-1 alpha-2 code (e.g. US, IN, GB)'),
  sameAs: z.array(SameAsUrlSchema).min(1, 'At least one verified authority sameAs link (e.g., Wikidata or Wikipedia) is required for corroboration'),
  replacesEntity: ReplacesEntitySchema.optional(),
});

export type EntityIdentity = z.infer<typeof EntityIdentitySchema>;
