import { Router } from 'express';
import DictionaryController from '../controllers/dictionary.js';

const router = Router();

// Look up a word: any signed-in user.
router.get('/entries', DictionaryController.lookup);

export default router;
