-- Every room is played by hand: players tick the called numbers and press BINGO. No automatic winners.
UPDATE rooms SET mode = 'strict' WHERE mode <> 'strict';
