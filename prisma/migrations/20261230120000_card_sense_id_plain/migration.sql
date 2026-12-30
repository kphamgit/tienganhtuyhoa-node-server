-- Card.sense_id is now a sense id in VietDictionary, which holds the dictionary:
-- no foreign key to the local "Sense" table (whose copy is no longer synced).
-- The column, its values and its index stay.
ALTER TABLE "Card" DROP CONSTRAINT "Card_sense_id_fkey";
