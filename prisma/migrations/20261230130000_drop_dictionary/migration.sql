-- The dictionary is in VietDictionary (see src/vietDictionary.ts): the local copy,
-- once filled by the dictionary sync, is dropped. Children first.
-- Card.sense_id (sense ids in VietDictionary) stays; its link to "Sense" was
-- dropped in 20261230120000_card_sense_id_plain.
DROP TABLE "Example";
DROP TABLE "Idiom";
DROP TABLE "Sense";
DROP TABLE "PartOfSpeech";
DROP TABLE "DictEntry";
